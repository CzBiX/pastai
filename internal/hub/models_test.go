package hub

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"

	"pastai/internal/protocol"
)

func TestPickModels(t *testing.T) {
	const picker = `{"recent":2,"total":4,"rows":[
		{"provider":"b","id":"1","name":"B1","current":true,"roles":[{"role":"default","label":"default"}]},
		{"provider":"a","id":"1","name":"A1"},
		{"provider":"a","id":"2","name":"A2"},
		{"provider":"b","id":"2","name":"B2"}]}`
	const catalog = `{"models":[
		{"provider":"a","id":"1","contextWindow":1000,"int":51.6,"reasoning":true,"thinking":{"efforts":["low","high"]},"input":["text","image"],"cost":{"input":3,"output":15}},
		{"provider":"a","id":"2","reasoning":true,"input":["text"],"cost":{"input":0,"output":0}},
		{"provider":"b","id":"1","input":["text","image"],"cost":{"input":-1,"output":-1}},
		{"provider":"b","id":"2","input":["text"]},
		{"provider":"c","id":"1","input":["text"]}]}`
	var listed omprpc.ModelPickerResult
	if err := json.Unmarshal([]byte(picker), &listed); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		name          string
		params        protocol.ModelsParams
		rows          string
		recent, total int
		counts        string
	}{
		{"all", protocol.ModelsParams{}, "b/1 a/1 a/2 b/2", 2, 4, "a2 b2 c0"},
		{"provider", protocol.ModelsParams{Provider: "a"}, "a/1 a/2", 1, 2, "a2 b2 c0"},
		{"only recent ones left", protocol.ModelsParams{Images: true}, "b/1 a/1", 0, 2, "a1 b1 c0"},
		{"combined", protocol.ModelsParams{Provider: "b", Reasoning: true}, "", 0, 0, "a2 b0 c0"},
		{"roles are not filtered", protocol.ModelsParams{Query: "@", Provider: "a", Reasoning: true}, "b/1 a/1 a/2 b/2", 2, 4, "a0 b0 c0"},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, err := pickModels(listed, []byte(catalog), test.params)
			if err != nil {
				t.Fatal(err)
			}
			var rows, counts []string
			for _, row := range got.Rows {
				rows = append(rows, row.Provider+"/"+row.ID)
			}
			for _, provider := range got.Providers {
				counts = append(counts, fmt.Sprint(provider.ID, provider.Count))
			}
			if strings.Join(rows, " ") != test.rows || got.Recent != test.recent || got.Total != test.total || strings.Join(counts, " ") != test.counts {
				t.Errorf("rows %v, recent %d, total %d, providers %v", rows, got.Recent, got.Total, counts)
			}
		})
	}

	got, err := pickModels(listed, []byte(catalog), protocol.ModelsParams{})
	if err != nil {
		t.Fatal(err)
	}
	want := []protocol.ModelRow{
		{Provider: "b", ID: "1", Name: "B1", Current: true, Roles: []string{"default"}},
		{Provider: "a", ID: "1", Name: "A1", Window: 1000, Efforts: []string{"low", "high"}, Intelligence: 52, Price: &protocol.ModelPrice{Input: 3, Output: 15}},
	}
	if !reflect.DeepEqual(got.Rows[:2], want) {
		t.Errorf("rows: %+v", got.Rows[:2])
	}
}
