package grib

import (
	"math"
	"os"
	"testing"
)

// the pure parts, without ecCodes
func TestMessagesAndAt(t *testing.T) {
	g2 := func(body string) []byte {
		n := 16 + len(body) + 4
		m := []byte{'G', 'R', 'I', 'B', 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, byte(n)}
		return append(append(m, body...), "7777"...)
	}
	data := append(append([]byte("junk"), g2("abc")...), g2("defgh")...)
	msgs, err := Messages(data)
	if err != nil || len(msgs) != 2 || len(msgs[1]) != 25 {
		t.Fatal(len(msgs), err)
	}
	if _, err := Messages(data[:len(data)-2]); err == nil {
		t.Error("a cut message is read")
	}
	if _, err := Messages([]byte("nothing")); err == nil {
		t.Error("no messages")
	}
	// a global grid of 1° from 0°E, north to south: the value is the longitude
	f := &Field{Lon1: 0, Lat1: 90, Di: 1, Dj: -1, Ni: 360, Nj: 181, Values: make([]float64, 360*181)}
	for j := range 181 {
		for i := range 360 {
			f.Values[j*360+i] = float64(i)
		}
	}
	if v := f.At(10.5, 40.2); math.Abs(v-10.5) > 1e-9 {
		t.Error(v)
	}
	// west of Greenwich: 359.5° between 359 and 0 (wraps)
	if v := f.At(-0.5, 40); math.Abs(v-179.5) > 1e-9 {
		t.Error(v)
	}
	if !math.IsNaN(f.At(0, 91)) {
		t.Error("north of the pole")
	}
	// a regional grid: outside it, nothing
	r := &Field{Lon1: -10, Lat1: 44, Di: 0.5, Dj: -0.5, Ni: 41, Nj: 21, Values: make([]float64, 41*21)}
	if !math.IsNaN(r.At(11, 40)) || !math.IsNaN(r.At(-11, 40)) || math.IsNaN(r.At(-0.4, 39.5)) {
		t.Error("the regional grid")
	}
}

// with ecCodes (the runtime image; locally, when it is installed): a sample written and read back
func TestDecodeWithEcCodes(t *testing.T) {
	if err := Available(); err != nil {
		t.Skip(err)
	}
	values := make([]float64, 4*3)
	for i := range values {
		values[i] = 280 + float64(i)
	}
	msg, err := Sample(-1, 40, 0.5, 0.5, 4, 3, values)
	if err != nil {
		t.Fatal(err)
	}
	msgs, err := Messages(msg)
	if err != nil || len(msgs) != 1 {
		t.Fatal(err)
	}
	f, err := Decode(msgs[0])
	if err != nil {
		t.Fatal(err)
	}
	if f.Ni != 4 || f.Nj != 3 || f.Lat1 != 40 || f.Dj != -0.5 || f.Reference.Format("2006-01-02") != "2026-12-22" {
		t.Errorf("%+v", f)
	}
	if v := f.At(-0.75, 39.75); math.Abs(v-282.5) > 0.01 {
		t.Error(v)
	}
	// a real file, when one is given (GRIB_TEST_FILE)
	if path := os.Getenv("GRIB_TEST_FILE"); path != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		msgs, err := Messages(data)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range msgs {
			f, err := Decode(m)
			if err != nil {
				t.Fatal(err)
			}
			t.Logf("%s %s %s valid %s: %d × %d from %g, %g every %g, %g; Valencia %.2f", f.ShortName, f.Units, f.StepRange, f.Valid, f.Ni, f.Nj, f.Lon1, f.Lat1, f.Di, f.Dj, f.At(-0.376, 39.47))
		}
	}
}
