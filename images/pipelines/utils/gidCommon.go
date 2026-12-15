package utils

import (
	"regexp"
	"slices"
	"strings"
)

// The results of RamSeries with the names that go.fem gives to its own (fem_go_lib fem/FORMAT.md, §11, Fields): the same result has
// the same name wherever it comes from. Those of the shells in the local axes of each element end in '.
//
// Of what RamSeries writes of the shells only some are kept: the displacements, the forces and the moments with their
// principal values, the von Mises stress of each face and the reactions. The principal values are always calculated from
// the components: some versions of RamSeries write 1 as NI and MI.

var (
	gidReactions  = regexp.MustCompile(`(?i)^(m_)?reactions?$`)
	gidNotNeeded  = regexp.MustCompile(`(?i)^rotations?$|reactions|^shells//`)
	gidForces     = regexp.MustCompile(`(?i)^shells//(?:strengths//)?(axial_force|momentus|moments?)$`)
	gidShear      = regexp.MustCompile(`(?i)^shells//(?:strengths//)?shear(?://q(x|y)'?)?$`)
	gidFaceStress = regexp.MustCompile(`(?i)^shells//stresses(?:_|//)(top|bottom)$`)
	gidBarForce   = regexp.MustCompile(`(?i)^beams//(?:strengths//)?(axial_force|torsor|torsion|(?:(y|z)'?_(shear|momentus|moments?)))$`)
	gidBarMost    = regexp.MustCompile(`(?i)^beams//max_stresses//(sx|txy|txz|von_?mises)$`)
	gidSolid      = regexp.MustCompile(`(?i)^solids//stresses$`)
	gidSolidMore  = regexp.MustCompile(`(?i)^solids//(principal_stresses|equivalent_stresses)//`)
	gidFaceSide   = regexp.MustCompile(`(?i)(?:^|[/_])(top|bottom)(?:[/_]|$)`)
)

// gidBase takes the "_2" from the path of a series that RamSeries gives twice. copied: it has the same values as the first.
func gidBase(s *gidSeries, byPath map[string]*gidSeries) (path, again string, copied bool) {
	suffix := gidAgain.FindString(s.path)
	if suffix == "" {
		return s.path, "", false
	}
	base := byPath[strings.TrimSuffix(gidFlat(s.path), suffix)]
	if base == nil || base == s {
		return s.path, "", false
	}
	return strings.TrimSuffix(s.path, suffix), suffix, s.sameAs(base)
}

func gidFlat(path string) string { return strings.ReplaceAll(path, "//", "_") }

// gidCommon names the results of RamSeries that are kept; rest are the series that are not of the shells, with the names
// of the file. several: there is more than one load case, which the pipeline can add up.
func gidCommon(series []*gidSeries, several bool) (items, displacements []*gidItem, rest []*gidSeries, copies, short []string) {
	byPath := map[string]*gidSeries{}
	for _, s := range series {
		byPath[gidFlat(s.path)] = s
	}
	byName := map[string]*gidItem{}
	add := func(name, again string, item gidItem) *gidItem {
		name += again
		if byName[name] != nil { // given in two folders
			return byName[name]
		}
		item.name = name
		if item.unit == "" && item.series != nil {
			item.unit = item.series.unit
		}
		items = append(items, &item)
		byName[name] = &item
		return &item
	}
	face := func(side string) string { return strings.ToUpper(side[:1]) + strings.ToLower(side[1:]) }
	var stresses, mises []*gidSeries
	solids := slices.ContainsFunc(series, func(s *gidSeries) bool { return s.kind == "matrix" && s.columns() == 6 && gidSolid.MatchString(s.path) })
	for _, s := range series {
		path, again, copied := gidBase(s, byPath)
		if copied {
			copies = append(copies, s.path)
			continue
		}
		n := s.columns()
		segments := strings.Split(path, "//")
		column := func(name string, c int, hidden bool) *gidItem {
			return add(name, again, gidItem{series: s, column: c, linear: true, hidden: hidden})
		}
		// the three components of a vector, and its size
		vector := func(prefix, size string, hidden bool) []*gidItem {
			of, list := map[string]*gidItem{}, []*gidItem{}
			for c, axis := range []string{"x", "y", "z"} {
				if c < n {
					of[axis] = column(prefix+strings.ToUpper(axis), c, hidden)
					list = append(list, of[axis])
				}
			}
			item := gidItem{series: s, derived: &gidDerived{"magnitude", of}, linear: true}
			if hidden {
				item.vector = map[bool]string{true: "moment", false: "force"}[strings.HasPrefix(prefix, "M_")]
			}
			add(size, again, item)
			return list
		}
		switch {
		case s.onNodes && s.kind == "vector" && n >= 2 && gidDisplacement.MatchString(segments[len(segments)-1]) && (again != "" || len(displacements) == 0):
			list := vector("Disp_", "Disp_Magnitude", false)
			if again == "" {
				displacements = list
			}
		case s.onNodes && s.kind == "vector" && n >= 3 && gidReactions.MatchString(path):
			name := "Reactions"
			if strings.HasPrefix(strings.ToLower(path), "m_") {
				name = "M_Reactions"
			}
			vector(name+"_", name, true)
		case s.kind == "matrix" && n >= 3 && gidForces.MatchString(path):
			kind := "N"
			if strings.HasPrefix(strings.ToLower(segments[len(segments)-1]), "m") {
				kind = "M"
			}
			xy := 2
			if n == 6 { // xx, yy, zz, xy, yz, xz
				xy = 3
			}
			of := map[string]*gidItem{"xx": column("Shell_"+kind+"x'", 0, false), "yy": column("Shell_"+kind+"y'", 1, false), "xy": column("Shell_"+kind+"xy'", xy, false)}
			add("Shell_"+kind+"1", again, gidItem{series: s, derived: &gidDerived{"planeMax", of}, linear: true, vector: "principalMax"})
			add("Shell_"+kind+"2", again, gidItem{series: s, derived: &gidDerived{"planeMin", of}, linear: true, vector: "principalMin"})
		case gidShear.MatchString(path):
			if axis := gidShear.FindStringSubmatch(path)[1]; axis != "" {
				column("Shell_Q"+strings.ToLower(axis)+"'", 0, false)
			} else if n >= 2 {
				column("Shell_Qx'", 0, false)
				column("Shell_Qy'", 1, false)
			}
		case s.kind == "scalar" && gidBarForce.MatchString(path):
			m := gidBarForce.FindStringSubmatch(path)
			name := map[byte]string{'a': "Axial_Force", 't': "Torsion"}[strings.ToLower(m[1])[0]]
			if m[2] != "" {
				name = map[byte]string{'s': "Shear_", 'm': "Bending_Moment_"}[strings.ToLower(m[3])[0]] + strings.ToUpper(m[2])
			}
			column(name, 0, false)
		case s.kind == "scalar" && gidBarMost.MatchString(path):
			// the largest of each section: they do not add up
			name := gidBarMost.FindStringSubmatch(path)[1]
			if gidMises.MatchString(name) {
				name = "Von_Mises"
			} else {
				name = strings.ToUpper(name[:1]) + strings.ToLower(name[1:])
			}
			column("Beam_Max_"+name, 0, false).linear = false
		case s.kind == "matrix" && n == 6 && gidSolid.MatchString(path):
			of := map[string]*gidItem{}
			for c, name := range []string{"Sx", "Sy", "Sz", "Txy", "Tyz", "Tzx"} {
				of[gidTensor[c]] = column("Stress_"+name, c, false)
			}
			for _, d := range [][2]string{{"Stress_S1", "principalMax"}, {"Stress_S2", "principalMid"}, {"Stress_S3", "principalMin"}, {"Von_Mises", "vonMises"}} {
				add(d[0], again, gidItem{series: s, derived: &gidDerived{d[1], of}, linear: true})
			}
		case solids && gidSolidMore.MatchString(path): // calculated from the stresses
		case s.kind == "matrix" && gidFaceStress.MatchString(path):
			stresses = append(stresses, s)
		case s.kind == "scalar" && strings.HasPrefix(strings.ToLower(path), "shells//") && gidMises.MatchString(path) && gidFaceSide.MatchString(path):
			mises = append(mises, s)
		case gidNotNeeded.MatchString(path):
		default:
			rest = append(rest, s)
		}
	}
	// The von Mises stress of each face: of several load cases, calculated from the stresses, which add up; of one, or
	// if the file does not have all its stresses, that of the file
	for _, s := range stresses {
		path, again, _ := gidBase(s, byPath)
		side := face(gidFaceStress.FindStringSubmatch(path)[1])
		given := slices.ContainsFunc(mises, func(m *gidSeries) bool {
			p, a, _ := gidBase(m, byPath)
			return a == again && face(gidFaceSide.FindStringSubmatch(p)[1]) == side
		})
		if s.columns() != 6 {
			if several {
				short = append(short, s.path)
			}
			continue
		}
		if given && !several {
			continue
		}
		of := map[string]*gidItem{}
		for c, name := range []string{"Sx", "Sy", "Sz", "Txy", "Tyz", "Txz"} {
			of[gidTensor[c]] = add("Shell_"+side+"_"+name, again, gidItem{series: s, column: c, linear: true, hidden: true})
		}
		add("Shell_"+side+"_Von_Mises", again, gidItem{series: s, derived: &gidDerived{"vonMises", of}, linear: true})
	}
	for _, s := range mises {
		path, again, _ := gidBase(s, byPath)
		add("Shell_"+face(gidFaceSide.FindStringSubmatch(path)[1])+"_Von_Mises", again, gidItem{series: s})
	}
	slices.SortStableFunc(items, func(a, b *gidItem) int { return gidOrder(a.name) - gidOrder(b.name) })
	return items, displacements, rest, copies, short
}

// gidOrder puts the results in the order of the list of the viewer, whatever that of the file.
func gidOrder(name string) int {
	for i, prefix := range []string{"Disp_", "Stress_", "Von_Mises", "Axial_Force", "Shear_", "Torsion", "Bending_", "Beam_", "Shell_N", "Shell_Q", "Shell_M", "Shell_Top_", "Shell_Bottom_", "Reactions", "M_Reactions"} {
		if strings.HasPrefix(name, prefix) {
			return i
		}
	}
	return 99
}
