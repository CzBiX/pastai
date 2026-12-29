package hub

import (
	"reflect"
	"testing"

	"pastai/internal/protocol"
)

func TestParseLimits(t *testing.T) {
	got, err := parseLimits([]byte(`{"reports":[
		{"provider":"p","limits":[{"label":"Credits","amount":{"unit":"credits"}}],"metadata":{"email":"open@x"}},
		{"provider":"p","fetchedAt":1798480000000,"metadata":{"email":"a@x"},"limits":[
			{"label":"5 Hour","window":{"id":"5h","resetsAt":1798489200000},"amount":{"used":9,"limit":100,"usedFraction":0.25}},
			{"label":"7 Day","amount":{"remainingFraction":0.75}},
			{"label":"Requests","amount":{"used":5,"limit":20}}]},
		{"provider":"q","metadata":{"accountId":"b"},"limits":[{"label":"Unused","amount":{"used":0,"limit":20}}]}]}`))
	if err != nil {
		t.Fatal(err)
	}
	want := []protocol.AccountLimits{
		{Provider: "p", Name: "a@x", FetchedAt: 1798480000000, Limits: []protocol.UsageLimit{
			{Label: "5 Hour", Window: "5h", Used: 0.25, ResetsAt: 1798489200000}, {Label: "7 Day", Used: 0.25}, {Label: "Requests", Used: 0.25},
		}},
		{Provider: "q", Name: "b", Limits: []protocol.UsageLimit{{Label: "Unused"}}},
	}
	if !reflect.DeepEqual(got.Accounts, want) {
		t.Fatalf("accounts: %+v", got.Accounts)
	}
}
