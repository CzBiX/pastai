package hub

import (
	"context"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"

	"pastai/internal/protocol"
)

var errBtwRunning = badRequest("A /btw question is still running; cancel it first")

// btwQuestion returns what follows /btw in a message.
func btwQuestion(text string) (question string, ok bool) {
	rest, ok := strings.CutPrefix(text, "/btw")
	if !ok || rest != "" && !unicode.IsSpace(rune(rest[0])) {
		return "", false
	}
	return strings.TrimSpace(rest), true
}

func btwTopic(record omprpc.BtwHistoryRecord) *protocol.BtwTopic {
	topic := &protocol.BtwTopic{ID: record.ID, Turns: []protocol.BtwTurn{{
		Question: record.Question, Answer: record.Answer, Status: protocol.BtwStatus(record.Status),
		Error: deref(record.Error), Time: record.CreatedAt,
	}}}
	for _, turn := range record.FollowUps {
		topic.Turns = append(topic.Turns, protocol.BtwTurn{
			Question: turn.Question, Answer: turn.Answer, Status: protocol.BtwStatus(turn.Status),
			Error: deref(turn.Error), Time: turn.CreatedAt,
		})
	}
	return topic
}

// btwLast is the last turn of the side question on screen, nil without one.
// Callers hold mu.
func (s *Session) btwLast() *protocol.BtwTurn {
	if s.btw == nil {
		return nil
	}
	return &s.btw.Turns[len(s.btw.Turns)-1]
}

func (s *Session) btwRunning() bool {
	last := s.btwLast()
	return last != nil && last.Status == protocol.BtwStatusRunning
}

// setBtw shows a side question. omp does not know which drafted messages can be
// sent or were, so those of the same topic are kept. Callers hold mu.
func (s *Session) setBtw(topic *protocol.BtwTopic) {
	if topic != nil && s.btw != nil && s.btw.ID == topic.ID {
		for i, turn := range s.btw.Turns[:min(len(topic.Turns), len(s.btw.Turns))] {
			if topic.Turns[i].Inject == "" {
				topic.Turns[i].Inject, topic.Turns[i].Sent = turn.Inject, turn.Sent
			}
		}
	}
	s.btw = topic
	s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeBtw, Btw: topic})
	if s.proc != nil {
		s.proc.client.mark()
	}
}

// AskBtw asks a side question. It runs beside the conversation, also during a turn.
func (s *Session) AskBtw(ctx context.Context, a protocol.BtwAskParams) error {
	question := strings.TrimSpace(a.Question)
	if question == "" {
		return badRequest("Type a question after /btw")
	}
	p, err := s.ensure(ctx)
	if err != nil {
		return err
	}
	// The answer streams in frames, which wait until the topic is known.
	p.gate.Lock()
	defer p.gate.Unlock()
	if p.session != s {
		return errMoved
	}
	command := omprpc.BtwCommand{Question: question}
	if a.TopicID != "" {
		command.RecordID = &a.TopicID
	}
	p.btwDelta.Reset()
	record, err := p.client.Btw(ctx, command)
	if err != nil {
		return rpcError(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	p.activeAt = time.Now()
	s.setBtw(btwTopic(record))
	return nil
}

// CancelBtw stops the answer; what there is of it stays.
func (s *Session) CancelBtw(ctx context.Context, topicID string) error {
	p, err := s.current()
	if err != nil {
		return err
	}
	_, err = p.client.BtwCancel(ctx, omprpc.BtwCancelCommand{RecordID: &topicID})
	return rpcError(err)
}

func (s *Session) BtwHistory(ctx context.Context) (protocol.BtwHistoryResult, error) {
	result := protocol.BtwHistoryResult{Topics: []protocol.BtwTopic{}}
	p, err := s.ensure(ctx)
	if err != nil {
		return result, err
	}
	records, err := p.client.GetBtwHistory(ctx)
	for _, record := range records {
		result.Topics = append(result.Topics, *btwTopic(record))
	}
	return result, rpcError(err)
}

// OpenBtw shows an earlier side question again.
func (s *Session) OpenBtw(ctx context.Context, topicID string) error {
	history, err := s.BtwHistory(ctx)
	if err != nil {
		return err
	}
	at := slices.IndexFunc(history.Topics, func(topic protocol.BtwTopic) bool { return topic.ID == topicID })
	if at < 0 {
		return &protocol.Error{Code: protocol.ErrorCodeNotFound, Message: "Side question not found"}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.btwRunning() {
		if s.btw.ID == topicID {
			return nil
		}
		return errBtwRunning
	}
	s.setBtw(&history.Topics[at])
	return nil
}

// CloseBtw puts the side question away; it stays in the history.
func (s *Session) CloseBtw(topicID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.btw == nil || s.btw.ID != topicID {
		return nil
	}
	if s.btwRunning() {
		return errBtwRunning
	}
	s.setBtw(nil)
	return nil
}

// SendBtw sends the message the last answer drafted to the conversation, where it
// steers a running turn.
func (s *Session) SendBtw(ctx context.Context, topicID string) error {
	p, err := s.ensure(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	last := s.btwLast()
	if last == nil || s.btw.ID != topicID || last.Inject == "" {
		s.mu.Unlock()
		return badRequest("There is no message to send")
	}
	if last.Sent {
		s.mu.Unlock()
		return &protocol.Error{Code: protocol.ErrorCodeAlreadyHandled, Message: "This message was already sent"}
	}
	text, turn := last.Inject, len(s.btw.Turns)-1
	s.btwSent(topicID, turn, true)
	s.mu.Unlock()
	if strings.HasPrefix(text, "/") {
		// A model wrote it, so it must not run as a command.
		text = " " + text
	}
	p.busy()
	steer := omprpc.StreamingBehaviorSteer
	if _, err := p.client.Call(ctx, "prompt", omprpc.PromptCommand{Message: text, StreamingBehavior: &steer}, longCall); err != nil {
		s.mu.Lock()
		s.btwSent(topicID, turn, false)
		s.mu.Unlock()
		return rpcError(err)
	}
	return nil
}

// btwSent marks the drafted message of a turn, if its topic is still on screen.
// Callers hold mu.
func (s *Session) btwSent(topicID string, turn int, sent bool) {
	if s.btw != nil && s.btw.ID == topicID {
		s.btw.Turns[turn].Sent = sent
		s.setBtw(s.btw)
	}
}

// btwRecord takes a new status of the side question. One of another topic comes
// from a session the process has left.
func (p *proc) btwRecord(v omprpc.BtwRecordEvent) {
	p.btwDelta.Reset()
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.btw == nil || s.btw.ID != v.Record.ID {
		return
	}
	p.activeAt = time.Now()
	topic := btwTopic(v.Record)
	topic.Turns[len(topic.Turns)-1].Inject = deref(v.Inject)
	s.setBtw(topic)
}

func (p *proc) flushBtw() {
	if p.btwDelta.Len() == 0 {
		return
	}
	text := p.btwDelta.String()
	p.btwDelta.Reset()
	s := p.session
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.btwRunning() && s.btw.ID == p.btwTopic {
		s.btwLast().Answer += text
		s.publish(protocol.SessionEvent{Type: protocol.SessionEventTypeBtwDelta, Text: text})
	}
}
