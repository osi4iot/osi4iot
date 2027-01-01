package nodes

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"pipelines/common"

	"github.com/osi4iot/fem_go_lib/fem"
)

// FEM Results node (docs/modelos_fem.md, section 8.1): what a calculation of fem_runner gave, without touching the
// model. Each calculation leaves a report (fem.Report, out/report.json): the lowest and the highest of each result in the
// model and in each of its groups, the reactions, and the histories of a transient analysis. The node takes from it
// the values of its settings, and compares them with their limits.

const (
	femResultsOfMessage = "message" // the calculation that the message tells: the end of a FEM Runner
	femResultsOfModel   = "model"   // the last calculation of a FEM model of the digital twin, with any message

	femReportFile     = "report.json"
	femResultsMaxSize = 32 << 20

	femResultsMax    = "max"    // the highest
	femResultsMin    = "min"    // the lowest
	femResultsAbs    = "abs"    // the largest, whatever its sign
	femResultsSeries = "series" // the history, of a transient analysis
)

const (
	femResultsOutput = iota
	femResultsOutputFails
)

var (
	femJobIdFormat       = regexp.MustCompile(`^fj_[A-Za-z0-9]{8,60}$`)
	femResultsStatistics = []string{femResultsMax, femResultsMin, femResultsAbs, femResultsSeries}
	femResultsChecks     = map[string]func(a, b float64) bool{
		"<":  func(a, b float64) bool { return a < b },
		"<=": func(a, b float64) bool { return a <= b },
		">":  func(a, b float64) bool { return a > b },
		">=": func(a, b float64) bool { return a >= b },
	}
)

// femResultValue is a value that the node gives.
type femResultValue struct {
	Name      string // in payload.values
	Field     string // as the report has it: uz, vonMises, My, reaction fz…
	Group     string // "": the whole model
	Statistic string
	Scale     float64 // what it is multiplied by: 1e-6 for Pa to MPa
	Check     string  // "": it is not compared
	Limit     float64
}

type femResultsConfig struct {
	Source  string
	Model   string
	Version int              // 0: the last calculation, of whatever version
	Values  []femResultValue // none: all those of the report
}

func parseFemResultsConfig(settings map[string]any) (*femResultsConfig, error) {
	cfg := &femResultsConfig{
		Source:  settingString(settings, "source", femResultsOfMessage),
		Model:   settingString(settings, "model", ""),
		Version: int(settingNumber(settings, "version", 0)),
	}
	switch cfg.Source {
	case femResultsOfMessage:
	case femResultsOfModel:
		if !common.FemModelName.MatchString(cfg.Model) {
			return nil, fmt.Errorf("choose the FEM model of the digital twin (its tab FEM Models)")
		}
		if cfg.Version < 0 {
			return nil, fmt.Errorf("version must be a version of the FEM model, or 0: that of its last calculation")
		}
	default:
		return nil, fmt.Errorf("source must be %q or %q", femResultsOfMessage, femResultsOfModel)
	}
	names := map[string]bool{}
	for i, raw := range settingMaps(settings, "values") {
		v := femResultValue{
			Name:      settingString(raw, "name", ""),
			Field:     settingString(raw, "field", ""),
			Group:     settingString(raw, "group", ""),
			Statistic: settingString(raw, "statistic", femResultsMax),
			Scale:     settingNumber(raw, "scale", 1),
			Check:     settingString(raw, "check", ""),
		}
		at := fmt.Sprintf("the value %d", i+1)
		if v.Name != "" {
			at = fmt.Sprintf("the value %q", v.Name)
		}
		switch {
		case v.Name == "" || strings.Contains(v.Name, "."):
			return nil, fmt.Errorf("%s needs a name, without points: it is read in payload.values", at)
		case names[v.Name]:
			return nil, fmt.Errorf("there are two values with the name %q", v.Name)
		case v.Field == "":
			return nil, fmt.Errorf("%s needs its result (uz, vonMises, My…)", at)
		case !slices.Contains(femResultsStatistics, v.Statistic):
			return nil, fmt.Errorf("%s: what is taken must be one of %s", at, strings.Join(femResultsStatistics, ", "))
		case v.Scale == 0:
			return nil, fmt.Errorf("%s: the scale cannot be 0", at)
		}
		if v.Check != "" {
			limit, ok := toNumber(raw["limit"])
			switch {
			case femResultsChecks[v.Check] == nil:
				return nil, fmt.Errorf("%s: the check must be <, <=, > or >=", at)
			case !ok:
				return nil, fmt.Errorf("%s needs the number that it is compared with", at)
			case v.Statistic == femResultsSeries:
				return nil, fmt.Errorf("%s is a history: check its greatest value", at)
			}
			v.Limit = limit
		}
		names[v.Name] = true
		cfg.Values = append(cfg.Values, v)
	}
	return cfg, nil
}

// femJobOfMessage is the calculation that a message tells. skip: why it has no results, when that is not a mistake.
func femJobOfMessage(payload map[string]any) (jobId, skip string, err error) {
	jobId, _ = payload["jobId"].(string)
	if !femJobIdFormat.MatchString(jobId) {
		return "", "", fmt.Errorf("the message has no payload.jobId: connect the output of the end of a FEM Runner, or choose the last calculation of a FEM model")
	}
	if payload["accepted"] != nil {
		return "", "the calculation has been sent, and has not ended: the results come by the output of the end of the FEM Runner", nil
	}
	if state, ok := payload["state"].(string); ok && state != "done" {
		return "", fmt.Sprintf("the calculation %s has no results: %s", jobId, state), nil
	}
	return jobId, "", nil
}

// femFieldKey is how the name of a result is compared: uz, UZ, Disp_Z (of the viewer) and "disp z" are the same.
func femFieldKey(name string) string {
	key := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, name)
	if rest, ok := strings.CutPrefix(key, "disp"); ok && len(rest) <= 1 {
		return "u" + rest
	}
	return key
}

// femRangeOf is the lowest and the highest of a result among those of the model or of a group. vonMises is that of the
// solids and of the shells.
func femRangeOf(fields map[string]fem.ReportRange, field string) (fem.ReportRange, bool) {
	var out fem.ReportRange
	found := false
	want := femFieldKey(field)
	for _, name := range slices.Sorted(maps.Keys(fields)) {
		key := femFieldKey(name)
		if key != want && !(want == "vonmises" && key == "shellvonmises") {
			continue
		}
		r := fields[name]
		if !found || r.Min.Value < out.Min.Value {
			out.Min = r.Min
		}
		if !found || r.Max.Value > out.Max.Value {
			out.Max = r.Max
		}
		found = true
	}
	return out, found
}

func femPick(r fem.ReportRange, statistic string) fem.ReportValue {
	if statistic == femResultsMin || statistic == femResultsAbs && math.Abs(r.Min.Value) > math.Abs(r.Max.Value) {
		return r.Min
	}
	return r.Max
}

// find is the value of the settings in the fields of a report, or of a point of a study.
func (v *femResultValue) find(fields map[string]fem.ReportRange, groups map[string]*fem.ReportGroup) (fem.ReportValue, float64, error) {
	where := "the model"
	if v.Group != "" {
		g := groups[v.Group]
		if g == nil {
			return fem.ReportValue{}, 0, fmt.Errorf("%s: the model has no group %q%s", v.Name, v.Group, femSome(slices.Sorted(maps.Keys(groups))))
		}
		fields, where = g.Fields, fmt.Sprintf("the group %q", v.Group)
	}
	r, ok := femRangeOf(fields, v.Field)
	if !ok {
		return fem.ReportValue{}, 0, fmt.Errorf("%s: %s has no result %q%s", v.Name, where, v.Field, femSome(slices.Sorted(maps.Keys(fields))))
	}
	at := femPick(r, v.Statistic)
	value := at.Value * v.Scale
	if v.Statistic == femResultsAbs {
		value = math.Abs(value)
	}
	return at, value, nil
}

func femSome(names []string) string {
	if len(names) == 0 {
		return ""
	}
	more := ""
	if len(names) > 30 {
		names, more = names[:30], "…"
	}
	return ": it has " + strings.Join(names, ", ") + more
}

// series is the history of a result: in a group, that of the node (or element) where it is the largest.
func (v *femResultValue) series(r *fem.Report) ([]float64, error) {
	want := femFieldKey(v.Field)
	var best []float64
	largest := -1.0
	var have []string
	for _, s := range r.Series {
		have = append(have, strings.TrimSpace(s.Group+" "+s.Field))
		if v.Group != "" && s.Group != v.Group || femFieldKey(s.Field) != want || len(s.Values) == 0 {
			continue
		}
		for k := range s.Values[0] {
			most := 0.0
			for _, row := range s.Values {
				most = math.Max(most, math.Abs(row[k]))
			}
			if most <= largest {
				continue
			}
			largest = most
			best = make([]float64, len(s.Values))
			for i, row := range s.Values {
				best[i] = row[k] * v.Scale
			}
		}
	}
	if best == nil {
		if len(have) == 0 {
			if len(r.Notes) > 0 {
				return nil, fmt.Errorf("%s: %s", v.Name, strings.Join(r.Notes, "; "))
			}
			return nil, fmt.Errorf("%s: the calculation has no histories: they are of a transient analysis, with output.history in the data of the model", v.Name)
		}
		return nil, fmt.Errorf("%s: there is no history of %q in %q%s", v.Name, v.Field, v.Group, femSome(have))
	}
	return best, nil
}

func (cfg *femResultsConfig) checks() bool {
	return slices.ContainsFunc(cfg.Values, func(v femResultValue) bool { return v.Check != "" })
}

// payload is what the node sends of a report. ok: all its checks are met.
func (cfg *femResultsConfig) payload(r *fem.Report) (out map[string]any, ok bool, err error) {
	out = map[string]any{"analysis": r.Analysis}
	if r.Converged != nil {
		out["converged"] = *r.Converged
	}
	if len(r.Frequencies) > 0 {
		out["frequencies"] = r.Frequencies
	}
	if r.CriticalFactor != nil {
		out["criticalFactor"] = *r.CriticalFactor
	}
	if len(r.Notes) > 0 {
		out["notes"] = r.Notes
	}
	if len(cfg.Values) == 0 {
		all, err := plainOf(map[string]any{"fields": r.Fields, "groups": r.Groups, "points": r.Points})
		if err != nil {
			return nil, false, err
		}
		for name, v := range all {
			if v != nil {
				out[name] = v
			}
		}
		return out, true, nil
	}

	values, where, series, checks := map[string]any{}, map[string]any{}, map[string]any{}, []any{}
	ok = true
	for i := range cfg.Values {
		v := &cfg.Values[i]
		if v.Statistic == femResultsSeries {
			list, err := v.series(r)
			if err != nil {
				return nil, false, err
			}
			series[v.Name] = list
			continue
		}
		at, value, err := v.find(r.Fields, r.Groups)
		if err != nil {
			return nil, false, err
		}
		values[v.Name] = value
		at.Value = 0
		if place, err := plainOf(at); err == nil {
			delete(place, "value")
			where[v.Name] = place
		}
		if v.Check != "" {
			met := femResultsChecks[v.Check](value, v.Limit)
			ok = ok && met
			checks = append(checks, map[string]any{"name": v.Name, "ok": met, "value": value, "check": v.Check, "limit": v.Limit})
		}
	}
	out["values"], out["where"] = values, where
	if len(series) > 0 {
		series["time"] = r.Time
		out["series"] = series
	}
	if cfg.checks() {
		out["checks"], out["ok"] = checks, ok
	}
	if len(r.Points) > 0 {
		points := make([]any, len(r.Points))
		for i, p := range r.Points {
			point := map[string]any{"parameters": p.Parameters}
			if p.Label != "" {
				point["label"] = p.Label
			}
			if p.Problem != "" {
				point["problem"] = p.Problem
			} else {
				of := map[string]any{}
				for j := range cfg.Values {
					if _, value, err := cfg.Values[j].find(p.Fields, p.Groups); err == nil && cfg.Values[j].Statistic != femResultsSeries {
						of[cfg.Values[j].Name] = value
					}
				}
				point["values"] = of
			}
			points[i] = point
		}
		out["points"] = points
	}
	return out, ok, nil
}

// plainOf is a value as its JSON is read.
func plainOf(v any) (map[string]any, error) {
	data, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	return out, json.Unmarshal(data, &out)
}
