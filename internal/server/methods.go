package server

import (
	"context"
	"encoding/json"

	"pastai/internal/protocol"
)

// serve answers one request. Requests that change a session keep running when
// the client disconnects: the prompt was sent.
func (c *conn) serve(ctx context.Context, frame protocol.ClientFrame) {
	h, files, git := c.server.cfg.Hub, c.server.cfg.Files, c.server.cfg.Git
	// Reading can stop when nobody waits for it.
	connected := ctx
	ctx = context.WithoutCancel(ctx)
	switch frame.Method {
	case "ping":
		c.reply(frame.ID, struct{}{})
	case "host.rename":
		handle(c, frame, func(p protocol.HostTitle) (any, error) { return nil, c.server.rename(p.Title) })
	case "tabs.list":
		if err := c.server.openTabs(func(list protocol.TabList) { c.reply(frame.ID, list) }); err != nil {
			c.fail(frame.ID, err)
		}
	case "tabs.update":
		handle(c, frame, func(p protocol.TabsUpdateParams) (any, error) { return nil, c.server.updateTabs(p) })
	case "devices.list":
		handle(c, frame, func(struct{}) (any, error) { return c.server.devices(c.device.ID) })
	case "devices.revoke":
		handle(c, frame, func(p protocol.DeviceParams) (any, error) { return nil, c.server.revoke(p.DeviceID) })
	case "sessions.watch":
		h.Watch(c, func(list protocol.SessionList) { c.reply(frame.ID, list) })
	case "sessions.update":
		handle(c, frame, func(p protocol.SessionUpdateParams) (any, error) { return nil, h.Update(p) })
	case "workspaces.add":
		handle(c, frame, func(p protocol.WorkspaceParams) (any, error) { return nil, h.AddWorkspace(p.Path) })
	case "workspaces.remove":
		handle(c, frame, func(p protocol.WorkspaceParams) (any, error) { return nil, h.RemoveWorkspace(p.Path) })
	case "dirs.list":
		handle(c, frame, func(p protocol.DirListParams) (any, error) {
			return protocol.DirListResult{Dirs: h.ListDirs(p.Prefix)}, nil
		})
	case "usage.limits":
		handle(c, frame, func(struct{}) (any, error) { return h.Limits(ctx) })
	case "session.create":
		handle(c, frame, func(p protocol.CreateParams) (any, error) {
			id, err := h.Create(p.Cwd)
			return protocol.SessionParams{SessionID: id}, err
		})
	case "session.subscribe":
		p, ok := decode[protocol.SubscribeParams](c, frame)
		if !ok {
			return
		}
		s, err := h.Session(p.SessionID)
		if err == nil {
			err = s.Subscribe(c, p.Cursor, func(result protocol.SubscribeResult) { c.reply(frame.ID, result) })
			if connected.Err() != nil {
				// Hub.Drop may have come before.
				s.Unsubscribe(c)
			}
		}
		if err != nil {
			c.fail(frame.ID, err)
		}
	case "session.unsubscribe":
		handle(c, frame, func(p protocol.SessionParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err == nil {
				s.Close(c)
			}
			return nil, nil
		})
	case "session.history":
		handle(c, frame, func(p protocol.HistoryParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.History(p), nil
		})
	case "session.images":
		handle(c, frame, func(p protocol.SessionParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.Images(), nil
		})
	case "session.item":
		handle(c, frame, func(p protocol.ItemParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.Item(p.ItemID)
		})
	case "session.command":
		handle(c, frame, func(p protocol.CommandParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.Command(p.ToolCallID)
		})
	case "session.prompt":
		handle(c, frame, func(p protocol.PromptParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			images, err := c.images(p.Uploads)
			if err != nil {
				return nil, err
			}
			result, err := s.Prompt(ctx, p, images)
			if err == nil {
				c.dropUploads(p.Uploads)
			}
			return result, err
		})
	case "session.resume":
		handle(c, frame, func(p protocol.SessionParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.Resume(ctx)
		})
	case "session.abort":
		handle(c, frame, func(p protocol.SessionParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.Abort(ctx)
		})
	case "session.shell.stop":
		handle(c, frame, func(p protocol.SessionParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.StopShell(ctx)
		})
	case "session.agent.stop":
		handle(c, frame, func(p protocol.AgentParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.StopAgent(ctx, p.AgentID)
		})
	case "session.job.stop":
		handle(c, frame, func(p protocol.JobParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.StopJob(ctx, p.JobID)
		})
	case "session.service.logs":
		handle(c, frame, func(p protocol.ServiceLogsParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			// It may wait for output, which nobody else needs.
			return s.ServiceLogs(connected, p.ServiceID, p.Cursor)
		})
	case "session.service.stop":
		handle(c, frame, func(p protocol.ServiceParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.StopService(ctx, p.ServiceID)
		})
	case "session.btw.ask":
		handle(c, frame, func(p protocol.BtwAskParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.AskBtw(ctx, p)
		})
	case "session.btw.cancel":
		handle(c, frame, func(p protocol.BtwParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.CancelBtw(ctx, p.TopicID)
		})
	case "session.btw.history":
		handle(c, frame, func(p protocol.SessionParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.BtwHistory(ctx)
		})
	case "session.btw.open":
		handle(c, frame, func(p protocol.BtwParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.OpenBtw(ctx, p.TopicID)
		})
	case "session.btw.close":
		handle(c, frame, func(p protocol.BtwParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.CloseBtw(p.TopicID)
		})
	case "session.btw.send":
		handle(c, frame, func(p protocol.BtwParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.SendBtw(ctx, p.TopicID)
		})
	case "session.answer":
		handle(c, frame, func(p protocol.AnswerParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.Answer(p)
		})
	case "session.queue.remove":
		handle(c, frame, func(p protocol.QueueParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.RemoveQueued(ctx, p)
		})
	case "session.queue.promote":
		handle(c, frame, func(p protocol.QueueParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.PromoteQueued(ctx, p)
		})
	case "session.contextBreakdown":
		handle(c, frame, func(p protocol.SessionParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.ContextBreakdown(connected)
		})
	case "session.models":
		handle(c, frame, func(p protocol.ModelsParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.Models(ctx, p)
		})
	case "session.setModel":
		handle(c, frame, func(p protocol.SetModelParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.SetModel(ctx, p)
		})
	case "session.setThinking":
		handle(c, frame, func(p protocol.SetThinkingParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.SetThinking(ctx, p.Level)
		})
	case "session.predict":
		handle(c, frame, func(p protocol.SessionParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err == nil {
				s.Predict()
			}
			return nil, err
		})
	case "session.predictWord":
		handle(c, frame, func(p protocol.PredictWordParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.PredictWord(ctx, p.Text)
		})
	case "session.acceptWord":
		handle(c, frame, func(p protocol.AcceptWordParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.AcceptWord(ctx, p)
		})
	case "session.commands":
		handle(c, frame, func(p protocol.SessionParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.Commands(ctx)
		})
	case "session.rename":
		handle(c, frame, func(p protocol.RenameParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.Rename(ctx, p.Title)
		})
	case "session.delete":
		handle(c, frame, func(p protocol.SessionParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.Delete(ctx)
		})
	case "session.fork":
		handle(c, frame, func(p protocol.ForkParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.Fork(ctx, p.ItemID)
		})
	case "session.rewind":
		handle(c, frame, func(p protocol.ItemParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return s.Rewind(ctx, p.ItemID)
		})
	case "session.openTerminal":
		handle(c, frame, func(p protocol.OpenTerminalParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			t, err := s.OpenTerminal(ctx, p.Cols, p.Rows)
			if err != nil {
				return nil, err
			}
			return t.Describe(), nil
		})
	case "session.switchBranch":
		handle(c, frame, func(p protocol.ItemParams) (any, error) {
			s, err := h.Session(p.SessionID)
			if err != nil {
				return nil, err
			}
			return nil, s.SwitchBranch(ctx, p.ItemID)
		})
	case "terminals.watch":
		c.server.cfg.Terminals.Watch(c, func(list protocol.TerminalList) { c.reply(frame.ID, list) })
	case "terminal.create":
		handle(c, frame, func(p protocol.TerminalCreateParams) (any, error) { return c.createTerminal(p) })
	case "terminal.attach":
		if p, ok := decode[protocol.TerminalParams](c, frame); ok {
			c.attach(frame.ID, p.TerminalID)
		}
	case "terminal.detach":
		handle(c, frame, func(p protocol.TerminalParams) (any, error) {
			c.detach(p.TerminalID)
			return nil, nil
		})
	case "terminal.resize":
		handle(c, frame, func(p protocol.TerminalResizeParams) (any, error) { return nil, c.resize(p) })
	case "terminal.close":
		handle(c, frame, func(p protocol.TerminalCloseParams) (any, error) {
			t, err := c.server.cfg.Terminals.Get(p.TerminalID)
			if err != nil {
				return nil, err
			}
			if !p.Force && h.TerminalWorks(t) {
				return protocol.TerminalCloseResult{Running: "omp"}, nil
			}
			return protocol.TerminalCloseResult{Running: t.Close(p.Force)}, nil
		})
	case "upload.begin":
		handle(c, frame, func(p protocol.UploadParams) (any, error) { return c.beginUpload(p) })
	case "upload.finish":
		handle(c, frame, func(p protocol.UploadFinishParams) (any, error) { return nil, c.finishUpload(p.UploadID) })
	case "upload.drop":
		handle(c, frame, func(p protocol.UploadFinishParams) (any, error) {
			c.dropUploads([]uint32{p.UploadID})
			return nil, nil
		})
	case "blob.get":
		p, ok := decode[protocol.BlobParams](c, frame)
		if !ok {
			return
		}
		s, err := h.Session(p.SessionID)
		if err != nil {
			c.fail(frame.ID, err)
			return
		}
		data, mime, err := s.Image(p)
		if err != nil {
			c.fail(frame.ID, err)
			return
		}
		c.download(frame.ID, data, mime)
	case "files.list":
		handle(c, frame, func(p protocol.FileParams) (any, error) { return files.List(connected, p) })
	case "files.search":
		handle(c, frame, func(p protocol.FileSearchParams) (any, error) { return files.Search(connected, p) })
	case "files.mention":
		handle(c, frame, func(p protocol.FileSearchParams) (any, error) { return files.Mention(connected, p) })
	case "files.read":
		handle(c, frame, func(p protocol.FileReadParams) (any, error) { return files.Read(p) })
	case "files.image":
		p, ok := decode[protocol.FileParams](c, frame)
		if !ok {
			return
		}
		data, mime, err := files.Image(p)
		if err != nil {
			c.fail(frame.ID, err)
			return
		}
		c.download(frame.ID, data, mime)
	case "files.write":
		handle(c, frame, func(p protocol.FileWriteParams) (any, error) { return files.Write(p) })
	case "git.status":
		handle(c, frame, func(p protocol.GitStatusParams) (any, error) { return git.Status(connected, p) })
	case "git.refs":
		handle(c, frame, func(p protocol.GitRefsParams) (any, error) { return git.Refs(connected, p) })
	case "git.commit":
		handle(c, frame, func(p protocol.TerminalCreateParams) (any, error) { return c.commit(connected, p) })
	case "git.diff":
		handle(c, frame, func(p protocol.GitDiffParams) (any, error) { return git.Diff(connected, p) })
	case "git.stage":
		handle(c, frame, func(p protocol.GitPathsParams) (any, error) { return nil, git.Stage(ctx, p) })
	case "git.unstage":
		handle(c, frame, func(p protocol.GitPathsParams) (any, error) { return nil, git.Unstage(ctx, p) })
	case "git.discard":
		handle(c, frame, func(p protocol.GitPathsParams) (any, error) { return nil, git.Discard(ctx, p) })
	default:
		c.fail(frame.ID, &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "Unknown method: " + frame.Method})
	}
}

func decode[P any](c *conn, frame protocol.ClientFrame) (P, bool) {
	var params P
	if len(frame.Params) > 0 {
		if err := json.Unmarshal(frame.Params, &params); err != nil {
			c.fail(frame.ID, &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "Invalid parameters: " + err.Error()})
			return params, false
		}
	}
	return params, true
}

func handle[P any](c *conn, frame protocol.ClientFrame, method func(P) (any, error)) {
	params, ok := decode[P](c, frame)
	if !ok {
		return
	}
	result, err := method(params)
	if err != nil {
		c.fail(frame.ID, err)
		return
	}
	if result == nil {
		result = struct{}{}
	}
	c.reply(frame.ID, result)
}
