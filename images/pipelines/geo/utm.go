// Package geo holds the geo sets of the Map panel (docs/mapas.md §7): fields on a regular grid, in longitude and latitude
// or in UTM, at some times, saved in a slide as a manifest.json and Parquet files that the browser reads by parts. Also
// what the scripts and the Weather node do with them: sample a point, interpolate the values of some points (IDW), draw
// isolines, and go between longitude/latitude and UTM.
package geo

import "math"

// UTM over the WGS84 ellipsoid (ETRS89 differs by less than a millimetre), with the series of Krüger to the fourth
// order in n (Karney 2011): far below a millimetre inside a zone, and the same in TypeScript (frontend map/utm.ts).

const (
	wgs84A  = 6378137.0
	wgs84F  = 1 / 298.257223563
	utmK0   = 0.9996
	utmE0   = 500000.0
	utmN0S  = 10000000.0
	maxZone = 60
)

var (
	utmN = wgs84F / (2 - wgs84F)
	utmA = wgs84A / (1 + utmN) * (1 + utmN*utmN/4 + utmN*utmN*utmN*utmN/64)
	// forward, inverse and latitude series
	utmAlpha, utmBeta, utmDelta = utmSeries(utmN)
)

func utmSeries(n float64) (alpha, beta, delta [4]float64) {
	n2, n3, n4 := n*n, n*n*n, n*n*n*n
	alpha = [4]float64{
		n/2 - 2*n2/3 + 5*n3/16 + 41*n4/180,
		13*n2/48 - 3*n3/5 + 557*n4/1440,
		61*n3/240 - 103*n4/140,
		49561 * n4 / 161280,
	}
	beta = [4]float64{
		n/2 - 2*n2/3 + 37*n3/96 - n4/360,
		n2/48 + n3/15 - 437*n4/1440,
		17*n3/480 - 37*n4/840,
		4397 * n4 / 161280,
	}
	delta = [4]float64{
		2*n - 2*n2/3 - 2*n3 + 116*n4/45,
		7*n2/3 - 8*n3/5 - 227*n4/45,
		56*n3/15 - 136*n4/35,
		4279 * n4 / 630,
	}
	return
}

// UTMZone is the zone of a longitude (without the exceptions of Norway and Svalbard).
func UTMZone(lon float64) int {
	z := int(math.Floor((lon+180)/6)) + 1
	return min(max(z, 1), maxZone)
}

func centralMeridian(zone int) float64 { return float64(zone-1)*6 - 180 + 3 }

// ToUTM gives the easting and northing of a point in a zone (south: the southern hemisphere's false northing).
func ToUTM(lon, lat float64, zone int, south bool) (x, y float64) {
	phi := lat * math.Pi / 180
	lambda := (lon - centralMeridian(zone)) * math.Pi / 180
	e := 2 * math.Sqrt(utmN) / (1 + utmN)
	t := math.Sinh(math.Atanh(math.Sin(phi)) - e*math.Atanh(e*math.Sin(phi)))
	xi := math.Atan2(t, math.Cos(lambda))
	eta := math.Atanh(math.Sin(lambda) / math.Sqrt(1+t*t))
	x, y = eta, xi
	for j, a := range utmAlpha {
		k := float64(2 * (j + 1))
		x += a * math.Cos(k*xi) * math.Sinh(k*eta)
		y += a * math.Sin(k*xi) * math.Cosh(k*eta)
	}
	x = utmE0 + utmK0*utmA*x
	y = utmK0 * utmA * y
	if south {
		y += utmN0S
	}
	return x, y
}

// FromUTM is the inverse of ToUTM.
func FromUTM(x, y float64, zone int, south bool) (lon, lat float64) {
	if south {
		y -= utmN0S
	}
	xi := y / (utmK0 * utmA)
	eta := (x - utmE0) / (utmK0 * utmA)
	xi1, eta1 := xi, eta
	for j, b := range utmBeta {
		k := float64(2 * (j + 1))
		xi1 -= b * math.Sin(k*xi) * math.Cosh(k*eta)
		eta1 -= b * math.Cos(k*xi) * math.Sinh(k*eta)
	}
	chi := math.Asin(math.Sin(xi1) / math.Cosh(eta1))
	phi := chi
	for j, d := range utmDelta {
		phi += d * math.Sin(float64(2*(j+1))*chi)
	}
	lambda := math.Atan2(math.Sinh(eta1), math.Cos(xi1))
	return centralMeridian(zone) + lambda*180/math.Pi, phi * 180 / math.Pi
}

// GridBearing turns a bearing from the true north at a point (degrees, clockwise: as on a map) into one from the north
// of a grid in metres (toGrid: its x, y of a longitude and latitude). In a UTM zone they differ by the convergence of the
// meridians, about (λ − λ₀)·sin φ: 1.6° at 2.6° from the central meridian at 39° N.
func GridBearing(lon, lat, bearing float64, toGrid func(lon, lat float64) (float64, float64)) float64 {
	x0, y0 := toGrid(lon, lat)
	x1, y1 := toGrid(lon, lat+0.001)
	return bearing + math.Atan2(x1-x0, y1-y0)*180/math.Pi
}
