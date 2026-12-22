// Package grib reads the fields of GRIB files (editions 1 and 2) with ecCodes (eccodes.go): the weather models of
// ECMWF, DWD, Météo-France and NOAA (docs/mapas.md §5.1, §7.3). Only regular grids in longitude and latitude
// (regular_ll), those of the open data of the models; the rest give an error.
package grib

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"time"
)

// Messages splits a GRIB file into its messages (each from "GRIB" to "7777")
func Messages(data []byte) ([][]byte, error) {
	var out [][]byte
	for i := 0; i+8 <= len(data); {
		if string(data[i:i+4]) != "GRIB" {
			i++
			continue
		}
		var length int
		switch data[i+7] {
		case 1:
			length = int(data[i+4])<<16 | int(data[i+5])<<8 | int(data[i+6])
		case 2:
			if i+16 > len(data) {
				return out, errors.New("a GRIB 2 message is cut")
			}
			l := binary.BigEndian.Uint64(data[i+8 : i+16])
			if l > uint64(len(data)) {
				return out, errors.New("a GRIB 2 message is longer than the file")
			}
			length = int(l)
		default:
			return out, fmt.Errorf("GRIB edition %d is not known", data[i+7])
		}
		if length < 16 || i+length > len(data) || string(data[i+length-4:i+length]) != "7777" {
			return out, errors.New("a GRIB message is cut or damaged")
		}
		out = append(out, data[i:i+length])
		i += length
	}
	if len(out) == 0 {
		return nil, errors.New("no GRIB messages")
	}
	return out, nil
}

// Field is a field of a GRIB message on a regular longitude and latitude grid
type Field struct {
	ShortName   string
	Name        string
	Units       string
	TypeOfLevel string
	Level       int64
	// the time of the analysis and the one the field is for
	Reference time.Time
	Valid     time.Time
	StepRange string
	// the grid: the first point, the increments (negative: towards the west or the south) and the points
	Lon1, Lat1 float64
	Di, Dj     float64
	Ni, Nj     int
	// row by row (j), each of Ni values from Lon1; NaN where there is none
	Values []float64
}

// Decode reads a message
func Decode(message []byte) (*Field, error) {
	h, err := newHandle(message)
	if err != nil {
		return nil, err
	}
	defer h.close()
	gridType, err := h.str("gridType")
	if err != nil {
		return nil, err
	}
	if gridType != "regular_ll" {
		return nil, fmt.Errorf("the GRIB grid is %s: only regular_ll is read", gridType)
	}
	f := &Field{}
	f.ShortName, _ = h.str("shortName")
	f.Name, _ = h.str("name")
	f.Units, _ = h.str("units")
	f.TypeOfLevel, _ = h.str("typeOfLevel")
	f.Level, _ = h.long("level")
	f.StepRange, _ = h.str("stepRange")
	ni, err1 := h.long("Ni")
	nj, err2 := h.long("Nj")
	lat1, err3 := h.double("latitudeOfFirstGridPointInDegrees")
	lon1, err4 := h.double("longitudeOfFirstGridPointInDegrees")
	di, err5 := h.double("iDirectionIncrementInDegrees")
	dj, err6 := h.double("jDirectionIncrementInDegrees")
	if err := errors.Join(err1, err2, err3, err4, err5, err6); err != nil {
		return nil, err
	}
	iNeg, _ := h.long("iScansNegatively")
	jPos, _ := h.long("jScansPositively")
	jConsecutive, _ := h.long("jPointsAreConsecutive")
	if jConsecutive != 0 {
		return nil, errors.New("a GRIB grid by columns is not read")
	}
	if ni < 2 || nj < 2 || ni*nj > 1<<26 || di <= 0 || dj <= 0 {
		return nil, fmt.Errorf("the GRIB grid of %d × %d points every %g°, %g° is not read", ni, nj, di, dj)
	}
	f.Ni, f.Nj, f.Lon1, f.Lat1 = int(ni), int(nj), lon1, lat1
	f.Di, f.Dj = di, dj
	if iNeg != 0 {
		f.Di = -di
	}
	if jPos == 0 {
		f.Dj = -dj
	}
	values, err := h.doubles("values")
	if err != nil {
		return nil, err
	}
	if len(values) != f.Ni*f.Nj {
		return nil, fmt.Errorf("the GRIB field has %d values for %d points", len(values), f.Ni*f.Nj)
	}
	if bitmap, _ := h.long("bitmapPresent"); bitmap != 0 {
		missing, err := h.double("missingValue")
		if err == nil {
			for i, v := range values {
				if v == missing {
					values[i] = math.NaN()
				}
			}
		}
	}
	f.Values = values
	f.Reference = dateTime(h, "dataDate", "dataTime")
	f.Valid = dateTime(h, "validityDate", "validityTime")
	return f, nil
}

// the time of two keys of ecCodes: yyyymmdd and hhmm
func dateTime(h *handle, dateKey, timeKey string) time.Time {
	d, err1 := h.long(dateKey)
	t, err2 := h.long(timeKey)
	if err1 != nil || err2 != nil {
		return time.Time{}
	}
	return time.Date(int(d/10000), time.Month(d/100%100), int(d%100), int(t/100), int(t%100), 0, 0, time.UTC)
}

// At is the value of the field at a point, bilinear between the four points around it (NaN outside the grid or where
// one of them has none). The longitudes go round the world when the grid does.
func (f *Field) At(lon, lat float64) float64 {
	fj := (lat - f.Lat1) / f.Dj
	step := math.Abs(f.Di)
	// how far east (or west, when it scans towards the west) of its first point, within one turn
	x := lon - f.Lon1
	if f.Di < 0 {
		x = -x
	}
	x = math.Mod(math.Mod(x, 360)+360, 360)
	fi := x / step
	global := step*float64(f.Ni) >= 359.999
	last := float64(f.Ni - 1)
	if global {
		last = float64(f.Ni)
	}
	if fj < 0 || fj > float64(f.Nj-1) || fi > last+1e-9 {
		return math.NaN()
	}
	i0, j0 := int(math.Floor(fi)), int(math.Floor(fj))
	i0, j0 = min(i0, f.Ni-1), min(j0, f.Nj-1)
	i1, j1 := i0+1, min(j0+1, f.Nj-1)
	if i1 >= f.Ni {
		if global {
			i1 = 0
		} else {
			i1 = i0
		}
	}
	ti, tj := fi-float64(i0), fj-float64(j0)
	at := func(i, j int) float64 { return f.Values[j*f.Ni+i] }
	return (1-tj)*((1-ti)*at(i0, j0)+ti*at(i1, j0)) + tj*((1-ti)*at(i0, j1)+ti*at(i1, j1))
}

// Sample is a message with a field of samples of ecCodes, for the tests: a regular grid with its values
func Sample(lon1, lat1, di, dj float64, ni, nj int, values []float64) ([]byte, error) {
	h, err := sampleHandle("regular_ll_sfc_grib2")
	if err != nil {
		return nil, err
	}
	defer h.close()
	lon2, lat2 := lon1+di*float64(ni-1), lat1-dj*float64(nj-1)
	for _, step := range []error{
		h.setLong("Ni", int64(ni)), h.setLong("Nj", int64(nj)),
		h.setDouble("latitudeOfFirstGridPointInDegrees", lat1), h.setDouble("longitudeOfFirstGridPointInDegrees", lon1),
		h.setDouble("latitudeOfLastGridPointInDegrees", lat2), h.setDouble("longitudeOfLastGridPointInDegrees", lon2),
		h.setDouble("iDirectionIncrementInDegrees", di), h.setDouble("jDirectionIncrementInDegrees", dj),
		h.setLong("dataDate", 20261222), h.setLong("dataTime", 0), h.setLong("forecastTime", 6),
	} {
		if step != nil {
			return nil, step
		}
	}
	if err := h.setDoubles("values", values); err != nil {
		return nil, err
	}
	return h.message()
}
