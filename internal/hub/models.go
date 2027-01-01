package hub

import (
	"encoding/json"
	"math"
	"slices"
	"strings"

	"github.com/can1357/oh-my-pi/sdk/go/omp-rpc"

	"pastai/internal/protocol"
)

// maxModelRows bounds what the browser gets and renders.
const maxModelRows = 100

// pickModels filters the rows of omp's model picker, which keep omp's order,
// and adds the facts only omp's catalog has.
func pickModels(listed omprpc.ModelPickerResult, catalog []byte, m protocol.ModelsParams) (protocol.ModelsResult, error) {
	result := protocol.ModelsResult{Rows: []protocol.ModelRow{}, Providers: []protocol.ModelProvider{}}
	type key struct{ provider, id string }
	type model struct {
		Provider      string  `json:"provider"`
		ID            string  `json:"id"`
		ContextWindow float64 `json:"contextWindow"`
		Int           float64 `json:"int"`
		Reasoning     bool    `json:"reasoning"`
		Thinking      struct {
			Efforts []string `json:"efforts"`
		} `json:"thinking"`
		Input []string            `json:"input"`
		Cost  protocol.ModelPrice `json:"cost"`
	}
	var available struct {
		Models []model `json:"models"`
	}
	if err := json.Unmarshal(catalog, &available); err != nil {
		return result, err
	}
	models := make(map[key]*model, len(available.Models))
	counts := map[string]int{}
	for i := range available.Models {
		found := &available.Models[i]
		models[key{found.Provider, found.ID}] = found
		counts[found.Provider] = 0
	}

	roles := strings.HasPrefix(m.Query, "@")
	for i, row := range listed.Rows {
		facts := models[key{row.Provider, row.ID}]
		if facts == nil {
			facts = &model{}
		}
		if !roles {
			if m.Reasoning && !facts.Reasoning || m.Images && !slices.Contains(facts.Input, "image") {
				continue
			}
			counts[row.Provider]++
			if m.Provider != "" && row.Provider != m.Provider {
				continue
			}
		}
		result.Total++
		if int64(i) < listed.Recent {
			result.Recent++
		}
		if len(result.Rows) == maxModelRows {
			continue
		}
		out := protocol.ModelRow{
			Provider:    row.Provider,
			ID:          row.ID,
			Name:        row.Name,
			Current:     row.Current != nil && *row.Current,
			OverContext: row.OverContext != nil && *row.OverContext,
		}
		if row.Role != nil {
			out.Role = *row.Role
		}
		for _, role := range row.Roles {
			out.Roles = append(out.Roles, role.Label)
		}
		out.Window, out.Intelligence = int(facts.ContextWindow), int(math.Round(facts.Int))
		if facts.Reasoning {
			out.Efforts = facts.Thinking.Efforts
		}
		if price := facts.Cost; price.Input >= 0 && price.Output >= 0 && price.Input+price.Output > 0 {
			out.Price = &price
		}
		result.Rows = append(result.Rows, out)
	}
	// Like omp: no split when every row is recent.
	if result.Recent == result.Total {
		result.Recent = 0
	}
	result.Recent = min(result.Recent, len(result.Rows))
	for id, count := range counts {
		result.Providers = append(result.Providers, protocol.ModelProvider{ID: id, Count: count})
	}
	slices.SortFunc(result.Providers, func(a, b protocol.ModelProvider) int { return strings.Compare(a.ID, b.ID) })
	return result, nil
}
