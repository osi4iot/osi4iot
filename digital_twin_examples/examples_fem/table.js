// a value whose keys the editor of the platform must not check (the optional parts of an example)
function loose(x) {
    return x;
}

// rows [{q, v, unit, target, ref, tol}] → a markdown table: the value of go.fem, the target, the difference and its source
function resultsTable(rows) {
    if (!rows.length) return "";
    const fmt = (x) => (typeof x !== "number" ? String(x) : x === 0 ? "0" : Math.abs(x) >= 1e5 || Math.abs(x) < 1e-3 ? (x < 0 ? "-" : "") + Math.abs(x).toExponential(3) : String(digits(x, 4)));
    const lines = ["| Quantity | go.fem | Target | Diff. | Reference |", "|---|---|---|---|---|"];
    for (const row of rows) {
        const unit = row.unit ? " " + row.unit : "";
        let target = "—", diff = "", ref = row.ref || "";
        if (typeof row.target === "number") {
            target = fmt(row.target) + unit;
            const rel = row.target !== 0 && !row.abs;
            const d = rel ? (row.v - row.target) / Math.abs(row.target) : row.v - row.target;
            const ok = Math.abs(d) <= (row.tol === undefined ? 0.02 : row.tol);
            diff = (ok ? "✅ " : "⚠️ ") + (rel ? (100 * d).toFixed(2) + " %" : fmt(d) + unit);
        }
        lines.push("| " + row.q + " | **" + fmt(row.v) + unit + "** | " + target + " | " + diff + " | " + ref + " |");
    }
    return lines.join("\n");
}

// x with n significant digits. (Of its size: the JavaScript of the nodes loses a negative number that rounds up to a power
// of 10, as −9.9999999 to −10)
function digits(x, n) {
    return Math.sign(x) * Number(Math.abs(x).toPrecision(n));
}
