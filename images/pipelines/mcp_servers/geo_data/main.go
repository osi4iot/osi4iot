// geo_data is the MCP server that gives a digital twin's AI agents the geo sets of its slides (docs/mapas.md §10.6):
// the forecasts of the Weather nodes (wind, rain, temperature…), the terrain of the Raster nodes, and the floods and
// winds over the terrain that fem_runner simulates. The agent lists them, reads the values at a point or an asset (at
// a time, or their series) and sums up a variable over an area ("what wind will there be at the hangar tomorrow at
// 15:00?", "what is the greatest depth the flood reaches at warehouse 3?", "how much area is under more than 0.5 m?").
//
// Usage: OSI4IOT_AGENTDATA_TOKEN=… geo_data
//
//	--data_url http://127.0.0.1:7072/v1/agentdata --group_id 1 --digital_twin_id 5
//
// pipelines starts it (nodes/aiAgentNode.go) with a token valid for this digital twin only; it reads through
// pipelines' agent data endpoint (package agentdata, geo.go), which reads the bucket in the digital twin's folder
// only. Read only.
package main

import (
	"context"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/mark3labs/mcp-go/mcp"
	"github.com/mark3labs/mcp-go/server"

	"pipelines/agentdata/client"
)

type tools struct {
	c *client.Client
}

const pointArgs = "The point: lon and lat (degrees), or asset (an asset of the group by its uid or description; " +
	"empty with no lon and lat: the digital twin's own asset)"

func main() {
	t := &tools{c: client.FromFlags()}

	s := server.NewMCPServer(
		"geo_data",
		"1.0.0",
		server.WithToolCapabilities(true),
		server.WithInstructions("The geo sets of the digital twin's slides: gridded fields over a map, each with its "+
			"times and variables. Weather forecasts (wind_10m as speed and the direction it comes from, rain, "+
			"temperature…), terrains (elevation), floods simulated (depth, velocity, and in <name>_max the greatest "+
			"depth, speed and the arrival of the water in hours) and winds adjusted to the terrain (wind_<h>m at h "+
			"metres above the ground). Start with list-geo-sets."),
	)

	s.AddTool(mcp.NewTool("list-geo-sets",
		mcp.WithDescription("List the geo sets of the digital twin's slides: their slide, name, source, issue time, "+
			"first and last time, variables with their units, the area they cover (west, south, east, north) and "+
			"their grid. Call it first: the other tools need the name of a set and of a variable."),
		mcp.WithString("slide", mcp.Description("Only the sets of this slide; empty: all")),
		mcp.WithString("timezone", mcp.Description(client.TimeZoneArg)),
	), t.list)

	s.AddTool(mcp.NewTool("point-values",
		mcp.WithDescription("The values of a geo set at a point or an asset: at one time (the nearest of the set), "+
			"or the series of its times in a range (at most 240, evenly chosen when there are more). A vector "+
			"(a wind, a velocity) is given as its speed and the direction it comes from (degrees from the north, "+
			"clockwise: 270 is a wind from the west). Values are interpolated between the centres of the cells."),
		mcp.WithString("set", mcp.Required(), mcp.Description("The geo set, as list-geo-sets names it")),
		mcp.WithString("slide", mcp.Description("Its slide, when several slides have a set so named")),
		mcp.WithString("variable", mcp.Description("One variable; empty: all")),
		mcp.WithNumber("lon", mcp.Description("Longitude of the point (degrees east)")),
		mcp.WithNumber("lat", mcp.Description("Latitude of the point (degrees north)")),
		mcp.WithString("asset", mcp.Description(pointArgs)),
		mcp.WithString("at", mcp.Description("One time: now, now+6h, now+1d/d+15h, 2026-12-24T15:00:00 (in the time zone)")),
		mcp.WithString("from", mcp.Description("Start of the series (same forms); with neither at nor from/to: all the times")),
		mcp.WithString("to", mcp.Description("End of the series")),
		mcp.WithString("timezone", mcp.Description(client.TimeZoneArg)),
	), t.point)

	s.AddTool(mcp.NewTool("area-summary",
		mcp.WithDescription("Sum up a variable of a geo set over an area: the whole set, a box, or a circle around "+
			"a point or an asset. At one time (the nearest to 'at', default now), or over the times (over = max, min "+
			"or mean of each cell, e.g. the greatest wind of the forecast, the greatest depth of a flood). Gives "+
			"the minimum and maximum with where (and when) they are, the mean, the area covered and, with a "+
			"threshold, the cells and area at or above it. A vector is summed up by its speed."),
		mcp.WithString("set", mcp.Required(), mcp.Description("The geo set, as list-geo-sets names it")),
		mcp.WithString("slide", mcp.Description("Its slide, when several slides have a set so named")),
		mcp.WithString("variable", mcp.Required(), mcp.Description("The variable")),
		mcp.WithArray("bbox", mcp.Description("A box: [west, south, east, north] in degrees"), mcp.WithNumberItems()),
		mcp.WithNumber("radius", mcp.Description("A circle of this radius (m) around the point (lon, lat or asset)")),
		mcp.WithNumber("lon", mcp.Description("Longitude of the centre of the circle")),
		mcp.WithNumber("lat", mcp.Description("Latitude of the centre of the circle")),
		mcp.WithString("asset", mcp.Description("The centre of the circle as an asset (uid or description)")),
		mcp.WithString("at", mcp.Description("The time (without over): now, now+6h, 2026-12-24T15:00:00")),
		mcp.WithString("over", mcp.Description("max, min or mean of each cell over the times (from–to, or all)"),
			mcp.Enum("", "max", "min", "mean")),
		mcp.WithString("from", mcp.Description("With over: the first time")),
		mcp.WithString("to", mcp.Description("With over: the last time")),
		mcp.WithNumber("threshold", mcp.Description("Count the cells and area at or above this value (e.g. depth 0.3 m, wind 15 m/s)")),
		mcp.WithString("timezone", mcp.Description(client.TimeZoneArg)),
	), t.area)

	if err := server.ServeStdio(s); err != nil {
		log.Fatalf("Server error: %v", err)
	}
}

// args are those the endpoint takes, from a tool call
func args(req mcp.CallToolRequest, keys ...string) map[string]any {
	in := req.GetArguments()
	out := map[string]any{}
	for _, k := range keys {
		switch v := in[k].(type) {
		case string:
			if strings.TrimSpace(v) != "" {
				out[k] = strings.TrimSpace(v)
			}
		case float64:
			out[k] = v
		case []any:
			if len(v) > 0 {
				out[k] = v
			}
		}
	}
	return out
}

func parseTime(text string) time.Time {
	t, _ := time.Parse(time.RFC3339, text)
	return t
}

func (t *tools) list(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	z := client.ZoneOf(req.GetArguments())
	var out struct {
		Sets []struct {
			Slide, Name, Source, Issued, Attribution, First, Last, Grid, Error string
			Times                                                              int
			Variables                                                          []struct{ Name, Units, Kind string }
			Bounds                                                             [4]float64
			Ranges                                                             map[string][2]float64
		} `json:"sets"`
	}
	if err := t.c.Call(ctx, "geo_sets", args(req, "slide", "timezone"), &out); err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	if len(out.Sets) == 0 {
		return mcp.NewToolResultText("The slides of the digital twin have no geo sets (a Weather, Raster or FEM Runner node saves them)."), nil
	}
	var b strings.Builder
	for _, s := range out.Sets {
		fmt.Fprintf(&b, "- %s (slide %s)", s.Name, s.Slide)
		if s.Error != "" {
			fmt.Fprintf(&b, ": %s\n", s.Error)
			continue
		}
		if s.Source != "" {
			fmt.Fprintf(&b, ", source %s", s.Source)
		}
		if s.Issued != "" {
			fmt.Fprintf(&b, ", issued %s", z.Time(parseTime(s.Issued)))
		}
		if s.Times == 1 {
			fmt.Fprintf(&b, "; one time, %s\n", z.Time(parseTime(s.First)))
		} else {
			fmt.Fprintf(&b, "; %d times from %s to %s\n", s.Times, z.Time(parseTime(s.First)), z.Time(parseTime(s.Last)))
		}
		var vars []string
		for _, v := range s.Variables {
			text := v.Name
			if v.Units != "" {
				text += " (" + v.Units
				if v.Kind == "vector" {
					text += ", vector: speed and direction"
				}
				text += ")"
			}
			if rg, ok := s.Ranges[v.Name]; ok {
				text += fmt.Sprintf(" %s to %s", client.Num(rg[0]), client.Num(rg[1]))
			}
			vars = append(vars, text)
		}
		fmt.Fprintf(&b, "  variables: %s\n", strings.Join(vars, "; "))
		fmt.Fprintf(&b, "  covers lon %.5f to %.5f, lat %.5f to %.5f; %s\n", s.Bounds[0], s.Bounds[2], s.Bounds[1], s.Bounds[3], s.Grid)
		if s.Attribution != "" {
			fmt.Fprintf(&b, "  attribution: %s\n", s.Attribution)
		}
	}
	b.WriteString(z.Note() + "\n")
	return mcp.NewToolResultText(b.String()), nil
}

func (t *tools) point(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	z := client.ZoneOf(req.GetArguments())
	var out struct {
		Slide, Set, Asset, Source, Issued string
		Lon, Lat                          float64
		Variables                         []struct{ Name, Units, Kind string }
		Rows                              []struct {
			Time   string
			Values map[string]*float64
		}
		Times, Shown int
	}
	if err := t.c.Call(ctx, "geo_point", args(req, "set", "slide", "variable", "lon", "lat", "asset", "at", "from", "to", "timezone"), &out); err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	var b strings.Builder
	where := fmt.Sprintf("(%.5f, %.5f)", out.Lon, out.Lat)
	if out.Asset != "" {
		where = out.Asset + " " + where
	}
	fmt.Fprintf(&b, "Geo set %s (slide %s) at %s", out.Set, out.Slide, where)
	if out.Issued != "" {
		fmt.Fprintf(&b, ", issued %s", z.Time(parseTime(out.Issued)))
	}
	b.WriteString(".\n")
	// the columns: each variable, a vector as speed and direction
	var columns, heads []string
	for _, v := range out.Variables {
		if v.Kind == "vector" {
			columns = append(columns, v.Name+"_speed", v.Name+"_direction")
			heads = append(heads, fmt.Sprintf("%s speed (%s)", v.Name, v.Units), v.Name+" from (°)")
		} else {
			columns = append(columns, v.Name)
			h := v.Name
			if v.Units != "" {
				h += " (" + v.Units + ")"
			}
			heads = append(heads, h)
		}
	}
	fmt.Fprintf(&b, "time | %s\n", strings.Join(heads, " | "))
	for _, r := range out.Rows {
		cells := []string{z.Time(parseTime(r.Time))}
		for _, c := range columns {
			if v := r.Values[c]; v != nil {
				cells = append(cells, client.Num(*v))
			} else {
				cells = append(cells, "-")
			}
		}
		b.WriteString(strings.Join(cells, " | ") + "\n")
	}
	if out.Shown < out.Times {
		fmt.Fprintf(&b, "%d of %d times shown, evenly chosen; ask a shorter range for all of them.\n", out.Shown, out.Times)
	}
	b.WriteString("- : no value there (outside the data, or dry). " + z.Note() + "\n")
	return mcp.NewToolResultText(b.String()), nil
}

func (t *tools) area(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	z := client.ZoneOf(req.GetArguments())
	var out map[string]any
	if err := t.c.Call(ctx, "geo_area", args(req, "set", "slide", "variable", "bbox", "radius", "lon", "lat", "asset", "at", "over", "from", "to", "threshold", "timezone"), &out); err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	num := func(k string) float64 { v, _ := out[k].(float64); return v }
	str := func(k string) string { v, _ := out[k].(string); return v }
	units := str("units")
	var b strings.Builder
	fmt.Fprintf(&b, "%s of the geo set %s (slide %s) over %s", str("variable"), str("set"), str("slide"), str("area"))
	switch over := str("over"); over {
	case "":
		fmt.Fprintf(&b, ", at %s", z.Time(parseTime(str("time"))))
	default:
		fmt.Fprintf(&b, ", the %s of each cell over %d times", over, int(num("times")))
	}
	b.WriteString(".\n")
	if num("with_value") == 0 {
		fmt.Fprintf(&b, "None of its %d cells has a value there.\n", int(num("cells")))
		return mcp.NewToolResultText(b.String()), nil
	}
	place := func(k string) string {
		p, _ := out[k].(map[string]any)
		v, _ := p["value"].(float64)
		lon, _ := p["lon"].(float64)
		lat, _ := p["lat"].(float64)
		text := fmt.Sprintf("%s %s at (%.5f, %.5f)", client.Num(v), units, lon, lat)
		if at, ok := p["time"].(string); ok && str("over") != "" {
			text += " on " + z.Time(parseTime(at))
		}
		return text
	}
	fmt.Fprintf(&b, "Cells with a value: %d of %d, %s m².\n", int(num("with_value")), int(num("cells")), client.Num(num("area_m2")))
	fmt.Fprintf(&b, "Maximum: %s\nMinimum: %s\nMean: %s %s\n", place("max"), place("min"), client.Num(num("mean")), units)
	if _, ok := out["threshold"]; ok {
		fmt.Fprintf(&b, "At or above %s %s: %d cells, %s m² (%.1f %% of the cells with a value).\n", client.Num(num("threshold")), units,
			int(num("cells_above")), client.Num(num("area_above_m2")), 100*num("fraction_above"))
	}
	b.WriteString(z.Note() + "\n")
	return mcp.NewToolResultText(b.String()), nil
}
