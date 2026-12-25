package graphtext

// The places of a group (docs/lugares_y_espacios.md): its sites (buildings and
// lands), their floors and the named spaces of each floor, and the assets in
// them, as the AI agents read them.

import (
	"fmt"
	"sort"
	"strings"
)

// Places are the places of a group and where its assets are, as admin_api
// gives them with the graph (nil from an older admin_api).
type Places struct {
	Floors []PlaceFloor `json:"floors"`
	Assets []PlaceAsset `json:"assets"`
}

// PlaceFloor is a floor the group has: whole, or only these spaces of it.
type PlaceFloor struct {
	FloorId     int          `json:"floorId"`
	SiteId      int          `json:"siteId"`
	Site        string       `json:"site"`
	SiteKind    string       `json:"siteKind"` // building or land (a land has only one floor: the ground)
	FloorNumber int          `json:"floorNumber"`
	Name        string       `json:"name"`
	Whole       bool         `json:"whole"`
	Spaces      []PlaceSpace `json:"spaces"`
}

// PlaceSpace is a named space of a floor: a room, a yard, a plot.
type PlaceSpace struct {
	Id   int    `json:"id"`
	Name string `json:"name"`
}

// PlaceAsset says the floor of an asset and its space (0: out of the spaces, a corridor).
type PlaceAsset struct {
	AssetId int  `json:"assetId"`
	FloorId int  `json:"floorId"`
	SpaceId *int `json:"spaceId"`
}

// Place is a site (FloorId 0), a floor (SpaceId 0) or a space.
type Place struct {
	SiteId, FloorId, SpaceId int
	names                    []string // from the site down
}

func (p *Place) String() string { return strings.Join(p.names, " / ") }

func (f *PlaceFloor) isLand() bool { return f.SiteKind == "land" }

func (f *PlaceFloor) label() string {
	s := fmt.Sprintf("Floor %d", f.FloorNumber)
	if f.Name != "" {
		s += " · " + f.Name
	}
	return s
}

// the names of a floor from its site (the ground of a land is not named)
func (f *PlaceFloor) names() []string {
	if f.isLand() {
		return []string{f.Site}
	}
	return []string{f.Site, f.label()}
}

// all the places: each site before its floors, each floor before its spaces
func (p *Places) all() []*Place {
	if p == nil {
		return nil
	}
	var out []*Place
	sites := map[int]bool{}
	for i := range p.Floors {
		f := &p.Floors[i]
		if !sites[f.SiteId] {
			sites[f.SiteId] = true
			out = append(out, &Place{SiteId: f.SiteId, names: []string{f.Site}})
		}
		if !f.isLand() {
			out = append(out, &Place{SiteId: f.SiteId, FloorId: f.FloorId, names: f.names()})
		}
		for _, s := range f.Spaces {
			out = append(out, &Place{SiteId: f.SiteId, FloorId: f.FloorId, SpaceId: s.Id, names: append(f.names(), s.Name)})
		}
	}
	return out
}

var plain = strings.NewReplacer("á", "a", "à", "a", "é", "e", "è", "e", "í", "i", "ï", "i", "ó", "o", "ò", "o", "ú", "u", "ü", "u", "ç", "c", "ñ", "n")

// a name to compare: any case, without accents
func folded(s string) string {
	return plain.Replace(strings.ToLower(strings.Join(strings.Fields(s), " ")))
}

// how a name answers to what was asked: 3 it is it, 2 it is its floor number or name, 1 it has it, 0 no
func (p *Place) answers(level int, asked string) int {
	name := folded(p.names[level])
	if name == asked {
		return 3
	}
	if p.FloorId != 0 && level == 1 && len(p.names) > 1 {
		for _, part := range strings.Split(name, " · ") {
			if part == asked {
				return 2
			}
		}
	}
	if strings.Contains(name, asked) {
		return 1
	}
	return 0
}

// FindPlace resolves a place by its name (any case and without accents; a part
// of the name is enough when no other place has it) or its path (Building C /
// Floor 0 / Workshop; levels may be left out).
func FindPlace(g *Graph, ref string) (*Place, error) {
	all := g.Places.all()
	if len(all) == 0 {
		return nil, fmt.Errorf("the group has no floors or spaces of its own to look in")
	}
	best := 0
	var found []*Place
	try := func(parts []string) {
		for _, p := range all {
			last := len(p.names) - 1
			rank := p.answers(last, parts[len(parts)-1])
			// the levels above, in order
			level := last - 1
			for k := len(parts) - 2; k >= 0 && rank > 0; k-- {
				for level >= 0 && p.answers(level, parts[k]) == 0 {
					level--
				}
				if level < 0 {
					rank = 0
				}
				level--
			}
			if rank > best {
				best, found = rank, nil
			}
			if rank > 0 && rank == best {
				found = append(found, p)
			}
		}
	}
	whole := folded(ref)
	if whole == "" {
		return nil, fmt.Errorf("say which place: a site, a floor or a space, by its name or its path")
	}
	try([]string{whole})
	if parts := splitPath(ref); len(found) == 0 && len(parts) > 0 {
		for i := range parts {
			parts[i] = folded(parts[i])
		}
		try(parts)
	}
	switch len(found) {
	case 0:
		return nil, fmt.Errorf("the group has no place %q; list-places without place shows them", ref)
	case 1:
		return found[0], nil
	}
	var names []string
	for i, p := range found {
		if i == 10 {
			names = append(names, fmt.Sprintf("and %d more", len(found)-10))
			break
		}
		names = append(names, p.String())
	}
	return nil, fmt.Errorf("several places answer to %q: %s. Give the path of one", ref, strings.Join(names, "; "))
}

func (p *Place) holds(floor *PlaceFloor, spaceId int) bool {
	return floor.SiteId == p.SiteId && (p.FloorId == 0 || p.FloorId == floor.FloorId) && (p.SpaceId == 0 || p.SpaceId == spaceId)
}

type spot struct {
	floor   *PlaceFloor
	spaceId int
}

// where each asset is, by its id
func (p *Places) spots() map[int]spot {
	out := map[int]spot{}
	if p == nil {
		return out
	}
	floors := map[int]*PlaceFloor{}
	for i := range p.Floors {
		floors[p.Floors[i].FloorId] = &p.Floors[i]
	}
	for _, a := range p.Assets {
		if f := floors[a.FloorId]; f != nil {
			s := spot{floor: f}
			if a.SpaceId != nil {
				s.spaceId = *a.SpaceId
			}
			out[a.AssetId] = s
		}
	}
	return out
}

func (s spot) String() string {
	names := s.floor.names()
	for _, sp := range s.floor.Spaces {
		if sp.Id == s.spaceId {
			names = append(names, sp.Name)
		}
	}
	return strings.Join(names, " / ")
}

// assetOf is the asset a node is or hangs from (nil: a folder of the group)
func (ix *index) assetOf(n *Node) *Node {
	seen := map[string]bool{}
	for ; n != nil && !seen[n.NodeUid]; n = ix.parent(n) {
		seen[n.NodeUid] = true
		if n.Kind == "asset" {
			return n
		}
	}
	return nil
}

func (n *Node) moves() bool { return n.GeolocationMode == "dynamic" }

const movesNote = "it moves: this is where it starts; where it is now, by its position"

// ListPlaces writes the places of the group, or one of them, with the assets
// of each one, at most limit assets.
func ListPlaces(g *Graph, in *Place, limit int) string {
	if g.Places == nil || len(g.Places.Floors) == 0 {
		return "The group has no sites, floors or spaces of its own.\n"
	}
	spots := g.Places.spots()
	here := map[int]map[int][]*Node{} // floor, space (0: out of them)
	var nowhere []*Node
	for i := range g.Nodes {
		n := &g.Nodes[i]
		if n.Kind != "asset" || n.IsConceptual() || n.IsControlRoom() {
			continue
		}
		s, ok := spots[n.AssetId]
		if !ok {
			nowhere = append(nowhere, n)
			continue
		}
		space := 0
		for _, sp := range s.floor.Spaces {
			if sp.Id == s.spaceId {
				space = sp.Id
			}
		}
		if here[s.floor.FloorId] == nil {
			here[s.floor.FloorId] = map[int][]*Node{}
		}
		here[s.floor.FloorId][space] = append(here[s.floor.FloorId][space], n)
	}
	var b strings.Builder
	left, total := limit, 0
	write := func(where string, list []*Node) {
		sort.SliceStable(list, func(i, j int) bool { return list[i].Name < list[j].Name })
		fmt.Fprintf(&b, "%s: %d\n", where, len(list))
		total += len(list)
		for i, n := range list {
			if left == 0 {
				fmt.Fprintf(&b, "    … and %d more: list-nodes with place shows them\n", len(list)-i)
				return
			}
			left--
			fmt.Fprintf(&b, "    - %s", n.label())
			if n.moves() {
				fmt.Fprintf(&b, " (%s)", movesNote)
			}
			b.WriteString("\n")
		}
	}
	for i := range g.Places.Floors {
		f := &g.Places.Floors[i]
		if in != nil && !(f.SiteId == in.SiteId && (in.FloorId == 0 || in.FloorId == f.FloorId)) {
			continue
		}
		what := "all of it"
		if !f.Whole {
			what = "only some of its spaces are of the group"
		}
		fmt.Fprintf(&b, "%s %s (%s)\n", f.kind(), strings.Join(f.names(), " / "), what)
		var empty []string
		for _, sp := range f.Spaces {
			if in != nil && !in.holds(f, sp.Id) {
				continue
			}
			if list := here[f.FloorId][sp.Id]; len(list) > 0 || (in != nil && in.SpaceId != 0) {
				write(fmt.Sprintf("  assets in %q", sp.Name), list)
			} else {
				empty = append(empty, sp.Name)
			}
		}
		if list := here[f.FloorId][0]; len(list) > 0 && (in == nil || in.SpaceId == 0) {
			write("  assets out of its spaces", list)
		}
		if n := len(empty); n > 0 {
			if n > 80 {
				empty = append(empty[:80], fmt.Sprintf("and %d more", n-80))
			}
			fmt.Fprintf(&b, "  spaces without assets: %s\n", strings.Join(empty, ", "))
		}
	}
	if in == nil && len(nowhere) > 0 {
		write("Without a floor", nowhere)
	}
	fmt.Fprintf(&b, "%d assets in all. Only the assets of this group: other groups may have theirs in the same places.\n", total)
	return b.String()
}

func (f *PlaceFloor) kind() string {
	if f.isLand() {
		return "Land"
	}
	return "Building"
}

// a line on the places for a system prompt ("" without them)
func placesLine(g *Graph) string {
	if g.Places == nil || len(g.Places.Floors) == 0 {
		return ""
	}
	var sites []string
	seen := map[int]bool{}
	spaces := 0
	for i := range g.Places.Floors {
		f := &g.Places.Floors[i]
		spaces += len(f.Spaces)
		if !seen[f.SiteId] {
			seen[f.SiteId] = true
			sites = append(sites, f.Site)
		}
	}
	if n := len(sites); n > 5 {
		sites = append(sites[:5], fmt.Sprintf("and %d more", n-5))
	}
	return fmt.Sprintf("Its places: %s; %d floors, %d named spaces. list-places says what is in each one.\n",
		strings.Join(sites, ", "), len(g.Places.Floors), spaces)
}
