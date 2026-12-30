package server

import (
	"encoding/json"
	"slices"

	"pastai/internal/protocol"
)

// storedTabs reads the open tabs. Call it with s.mu held.
func (s *Server) storedTabs() (list protocol.TabList, err error) {
	list.Tabs = []protocol.OpenTab{}
	data, err := s.cfg.Store.Tabs()
	if err == nil && data != "" {
		err = json.Unmarshal([]byte(data), &list)
	}
	return list, err
}

// openTabs calls reply with the open tabs, in order with the events that change them.
func (s *Server) openTabs(reply func(protocol.TabList)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.storedTabs()
	if err == nil {
		reply(list)
	}
	return err
}

// updateTabs changes the open tabs and tells every client, the one that asked too.
func (s *Server) updateTabs(p protocol.TabsUpdateParams) error {
	for _, place := range p.Open {
		if place.Tab.Key == "" || place.Tab.Kind == "" {
			return &protocol.Error{Code: protocol.ErrorCodeBadRequest, Message: "A tab needs a key and a kind"}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	list, err := s.storedTabs()
	if err != nil {
		return err
	}
	tabs := changeTabs(list.Tabs, p)
	if slices.Equal(tabs, list.Tabs) {
		return nil
	}
	data, err := json.Marshal(protocol.TabList{Tabs: tabs})
	if err != nil {
		return err
	}
	if err := s.cfg.Store.SetTabs(string(data)); err != nil {
		return err
	}
	for c := range s.conns {
		c.Send("tabs", data)
	}
	return nil
}

// changeTabs returns the tabs after a change. Closing or opening one twice does nothing more.
func changeTabs(tabs []protocol.OpenTab, p protocol.TabsUpdateParams) []protocol.OpenTab {
	tabs = slices.DeleteFunc(slices.Clone(tabs), func(tab protocol.OpenTab) bool { return slices.Contains(p.Close, tab.Key) })
	find := func(key string) int {
		return slices.IndexFunc(tabs, func(tab protocol.OpenTab) bool { return tab.Key == key })
	}
	for _, place := range p.Open {
		at := len(tabs)
		if old := find(place.Tab.Key); old >= 0 {
			at = old
			tabs = slices.Delete(tabs, old, old+1)
		}
		if after := find(place.After); after >= 0 {
			at = after + 1
		} else if before := find(place.Before); before >= 0 {
			at = before
		}
		tabs = slices.Insert(tabs, at, place.Tab)
	}
	return tabs
}
