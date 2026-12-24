package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/mark3labs/mcp-go/mcp"

	"pipelines/agentdata/client"
)

// folder-statistics: one field over all the sensors below a folder or an asset of the asset graph
func (t *tools) folderStatistics(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	args := req.GetArguments()
	z := client.ZoneOf(args)
	type stats struct {
		Count int64    `json:"count"`
		Avg   *float64 `json:"avg"`
		Min   *point   `json:"min"`
		Max   *point   `json:"max"`
	}
	var out struct {
		Under   string    `json:"under"`
		From    time.Time `json:"from"`
		To      time.Time `json:"to"`
		Sensors []struct {
			Sensor     string   `json:"sensor"`
			Asset      string   `json:"asset"`
			AssetPath  []string `json:"asset_path"`
			Field      string   `json:"field"`
			Units      string   `json:"units"`
			Statistics stats    `json:"statistics"`
		} `json:"sensors"`
		Totals struct {
			Sensors    int      `json:"sensors"`
			WithData   int      `json:"sensors_with_data"`
			Count      int64    `json:"count"`
			Avg        *float64 `json:"avg"`
			AvgOfAvgs  *float64 `json:"avg_of_sensors"`
			Min        *point   `json:"min"`
			MinSensor  string   `json:"min_sensor"`
			Max        *point   `json:"max"`
			MaxSensor  string   `json:"max_sensor"`
			MixedUnits bool     `json:"mixed_units"`
		} `json:"totals"`
		Without int `json:"sensors_without_the_field"`
	}
	call := map[string]any{
		"under": client.String(args, "under"), "field": client.String(args, "field"),
		"sensor_type": client.String(args, "sensor_type"), "from": client.String(args, "from"),
		"to": client.String(args, "to"), "timezone": client.String(args, "timezone"),
	}
	if err := t.c.Call(ctx, "folder_statistics", call, &out); err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	units := ""
	if len(out.Sensors) > 0 && out.Sensors[0].Units != "" && out.Sensors[0].Units != "-" && !out.Totals.MixedUnits {
		units = " " + out.Sensors[0].Units
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Field %q of the sensors below %s\nRange: %s to %s. %s\n", client.String(args, "field"), out.Under,
		z.Time(out.From), z.Time(out.To), z.Note())
	tot := out.Totals
	fmt.Fprintf(&b, "All together: %d sensors, %d with values in the range, %d values\n", tot.Sensors, tot.WithData, tot.Count)
	if tot.Avg != nil {
		fmt.Fprintf(&b, "Average of all the values: %s%s; average of the sensors' averages: %s%s\n",
			client.Num(*tot.Avg), units, client.Num(*tot.AvgOfAvgs), units)
	}
	if tot.Min != nil {
		fmt.Fprintf(&b, "Minimum: %s%s, %s at %s\n", client.Num(tot.Min.Value), units, tot.MinSensor, z.Time(tot.Min.Time))
	}
	if tot.Max != nil {
		fmt.Fprintf(&b, "Maximum: %s%s, %s at %s\n", client.Num(tot.Max.Value), units, tot.MaxSensor, z.Time(tot.Max.Time))
	}
	if tot.MixedUnits {
		b.WriteString("Warning: the sensors give this field in different units; the totals mix them.\n")
	}
	if out.Without > 0 {
		fmt.Fprintf(&b, "%d sensors there do not measure this field and were left out.\n", out.Without)
	}
	b.WriteString("Each sensor:\n")
	for _, s := range out.Sensors {
		where := s.Asset
		if len(s.AssetPath) > 0 {
			where += ", in " + strings.Join(s.AssetPath, " / ")
		}
		fmt.Fprintf(&b, "- %s, asset %s: ", s.Sensor, where)
		st := s.Statistics
		if st.Count == 0 || st.Avg == nil {
			b.WriteString("no values\n")
			continue
		}
		u := ""
		if s.Units != "" && s.Units != "-" {
			u = " " + s.Units
		}
		fmt.Fprintf(&b, "%d values, average %s%s", st.Count, client.Num(*st.Avg), u)
		if st.Min != nil && st.Max != nil {
			fmt.Fprintf(&b, ", min %s, max %s", client.Num(st.Min.Value), client.Num(st.Max.Value))
		}
		b.WriteString("\n")
	}
	return mcp.NewToolResultText(b.String()), nil
}
