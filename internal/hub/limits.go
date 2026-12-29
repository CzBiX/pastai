package hub

import (
	"context"
	"encoding/json"
	"os/exec"
	"time"

	"pastai/internal/protocol"
)

// Limits asks omp how much of their providers' usage limits its accounts used.
func (h *Hub) Limits(ctx context.Context) (protocol.LimitsResult, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, h.cfg.Omp, "usage", "--json")
	cmd.Env = h.cfg.Env
	out, err := cmd.Output()
	if err != nil {
		h.cfg.Log.Warn("read usage limits", "err", err)
		return protocol.LimitsResult{}, &protocol.Error{Code: protocol.ErrorCodeInternal, Message: "omp could not read the usage limits"}
	}
	return parseLimits(out)
}

// parseLimits reads the output of omp usage --json. Limits without a known
// share, such as open-ended credits, are left out.
func parseLimits(data []byte) (protocol.LimitsResult, error) {
	var report struct {
		Reports []struct {
			Provider  string  `json:"provider"`
			FetchedAt float64 `json:"fetchedAt"`
			Limits    []struct {
				Label  string `json:"label"`
				Window struct {
					ID       string  `json:"id"`
					ResetsAt float64 `json:"resetsAt"`
				} `json:"window"`
				Amount struct {
					Used              *float64 `json:"used"`
					Limit             float64  `json:"limit"`
					UsedFraction      *float64 `json:"usedFraction"`
					RemainingFraction *float64 `json:"remainingFraction"`
				} `json:"amount"`
			} `json:"limits"`
			Metadata struct {
				Email     string `json:"email"`
				AccountID string `json:"accountId"`
			} `json:"metadata"`
		} `json:"reports"`
	}
	if err := json.Unmarshal(data, &report); err != nil {
		return protocol.LimitsResult{}, err
	}
	result := protocol.LimitsResult{Accounts: []protocol.AccountLimits{}}
	for _, r := range report.Reports {
		account := protocol.AccountLimits{Provider: r.Provider, Name: r.Metadata.Email, FetchedAt: int64(r.FetchedAt)}
		if account.Name == "" {
			account.Name = r.Metadata.AccountID
		}
		for _, l := range r.Limits {
			limit := protocol.UsageLimit{Label: l.Label, Window: l.Window.ID, ResetsAt: int64(l.Window.ResetsAt)}
			switch a := l.Amount; {
			case a.UsedFraction != nil:
				limit.Used = *a.UsedFraction
			case a.RemainingFraction != nil:
				limit.Used = 1 - *a.RemainingFraction
			case a.Used != nil && a.Limit > 0:
				limit.Used = *a.Used / a.Limit
			default:
				continue
			}
			account.Limits = append(account.Limits, limit)
		}
		if len(account.Limits) > 0 {
			result.Accounts = append(result.Accounts, account)
		}
	}
	return result, nil
}
