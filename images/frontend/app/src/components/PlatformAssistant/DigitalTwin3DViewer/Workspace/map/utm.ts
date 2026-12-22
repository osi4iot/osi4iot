// UTM over WGS84 with the series of Krüger to the fourth order in n (Karney 2011), as pipelines (geo/utm.go): the grids of
// the geo sets in UTM (EPSG:326zz, EPSG:327zz, EPSG:258zz) go to longitude and latitude with it.
const A0 = 6378137;
const F = 1 / 298.257223563;
const K0 = 0.9996;
const E0 = 500000;
const N0_SOUTH = 10000000;
const n = F / (2 - F);
const [n2, n3, n4] = [n * n, n * n * n, n * n * n * n];
const A = (A0 / (1 + n)) * (1 + n2 / 4 + n4 / 64);
const ALPHA = [n / 2 - (2 * n2) / 3 + (5 * n3) / 16 + (41 * n4) / 180, (13 * n2) / 48 - (3 * n3) / 5 + (557 * n4) / 1440, (61 * n3) / 240 - (103 * n4) / 140, (49561 * n4) / 161280];
const BETA = [n / 2 - (2 * n2) / 3 + (37 * n3) / 96 - n4 / 360, n2 / 48 + n3 / 15 - (437 * n4) / 1440, (17 * n3) / 480 - (37 * n4) / 840, (4397 * n4) / 161280];
const DELTA = [2 * n - (2 * n2) / 3 - 2 * n3 + (116 * n4) / 45, (7 * n2) / 3 - (8 * n3) / 5 - (227 * n4) / 45, (56 * n3) / 15 - (136 * n4) / 35, (4279 * n4) / 630];
const RAD = Math.PI / 180;

const centralMeridian = (zone: number) => (zone - 1) * 6 - 180 + 3;

export const utmZone = (lon: number): number => Math.min(Math.max(Math.floor((lon + 180) / 6) + 1, 1), 60);

export const toUtm = (lon: number, lat: number, zone: number, south: boolean): [number, number] => {
    const phi = lat * RAD;
    const lambda = (lon - centralMeridian(zone)) * RAD;
    const e = (2 * Math.sqrt(n)) / (1 + n);
    const t = Math.sinh(Math.atanh(Math.sin(phi)) - e * Math.atanh(e * Math.sin(phi)));
    const xi = Math.atan2(t, Math.cos(lambda));
    const eta = Math.atanh(Math.sin(lambda) / Math.sqrt(1 + t * t));
    let [x, y] = [eta, xi];
    ALPHA.forEach((a, j) => {
        const k = 2 * (j + 1);
        x += a * Math.cos(k * xi) * Math.sinh(k * eta);
        y += a * Math.sin(k * xi) * Math.cosh(k * eta);
    });
    return [E0 + K0 * A * x, K0 * A * y + (south ? N0_SOUTH : 0)];
};

export const fromUtm = (x: number, y: number, zone: number, south: boolean): [number, number] => {
    const xi = (y - (south ? N0_SOUTH : 0)) / (K0 * A);
    const eta = (x - E0) / (K0 * A);
    let [xi1, eta1] = [xi, eta];
    BETA.forEach((b, j) => {
        const k = 2 * (j + 1);
        xi1 -= b * Math.sin(k * xi) * Math.cosh(k * eta);
        eta1 -= b * Math.cos(k * xi) * Math.sinh(k * eta);
    });
    const chi = Math.asin(Math.sin(xi1) / Math.cosh(eta1));
    let phi = chi;
    DELTA.forEach((d, j) => {
        phi += d * Math.sin(2 * (j + 1) * chi);
    });
    const lambda = Math.atan2(Math.sinh(eta1), Math.cos(xi1));
    return [centralMeridian(zone) + lambda / RAD, phi / RAD];
};

// what a CRS of a grid is: geographic (EPSG:4326), or a UTM zone; null: neither
export const parseCrs = (crs: string): { utm: false } | { utm: true; zone: number; south: boolean } | null => {
    if (crs === "EPSG:4326") return { utm: false };
    const m = /^EPSG:(258|326|327)(\d{2})$/.exec(crs);
    if (!m) return null;
    const zone = Number(m[2]);
    if (zone < 1 || zone > 60 || (m[1] === "258" && (zone < 28 || zone > 38))) return null;
    return { utm: true, zone, south: m[1] === "327" };
};
