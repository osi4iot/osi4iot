// The parameters of a FEM model (docs/modelos_fem.md, 4.3): the values of its data that change from one calculation to another.
// The model says them (summary.parameters, fem.Parameter of fem_go_lib); here the values of a calculation are checked, so that
// what is wrong is said at once, and a list of values of a parameter is made a parametric study.

export interface IParameter {
	label?: string;
	unit?: string;
	default: unknown; // a number, or a table in time: { t | dt, v }
	min?: number;
	max?: number;
}

// of each parameter: a number, a table or, for a study, a list of numbers
export type ParameterValues = Record<string, unknown>;

export interface IRunParameters {
	values: ParameterValues; // those of the run, with the ones by default: what its history says
	fixed: ParameterValues; // those that femgo job takes as parameters
	study?: Record<string, unknown>;
}

const MAX_POINTS = 500; // of a study (fem_go_lib)
const MAX_BYTES = 1024 * 1024;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const limitsProblem = (name: string, p: IParameter, values: unknown): string => {
	if (!Array.isArray(values) || values.length === 0 || !values.every(isNumber)) return `${name}: its values must be numbers`;
	if (p.min !== undefined && values.some((v) => v < p.min)) return `${name} is less than its minimum, ${p.min}`;
	if (p.max !== undefined && values.some((v) => v > p.max)) return `${name} is greater than its maximum, ${p.max}`;
	return "";
};

const problemOf = (name: string, p: IParameter, value: unknown): string => {
	if (!isObject(p.default)) return isNumber(value) || Array.isArray(value) ? limitsProblem(name, p, [value].flat()) : `${name} must be a number`;
	if (!isObject(value)) return `${name} must be a table in time: { t, v }`;
	// (the rest of a table is checked by the solver)
	const { t, dt, v } = value;
	if (!Array.isArray(v) || v.length < 2 || (dt === undefined ? !Array.isArray(t) || t.length !== v.length : !isNumber(dt) || dt <= 0)) {
		return `${name} must be a table in time: v, two or more numbers, and as many in t (or dt)`;
	}
	return limitsProblem(name, p, v);
};

// The values given to the parameters of a model, or what is wrong with them
export const readParameters = (of: unknown, given: unknown, study = true): IRunParameters | string => {
	const parameters = (isObject(of) ? of : {}) as Record<string, IParameter>;
	if (given !== undefined && !isObject(given)) return "parameters must be an object: the value of each parameter of the model";
	const asked = (given ?? {}) as ParameterValues;
	const names = Object.keys(parameters);
	for (const [name, value] of Object.entries(asked)) {
		if (!names.includes(name)) return `The model has no parameter ${name.slice(0, 80)}${names.length > 0 ? `: it has ${names.join(", ")}` : ""}`;
		const problem = problemOf(name, parameters[name], value);
		if (problem) return problem;
	}
	const values: ParameterValues = {};
	for (const name of names) {
		const value = asked[name] ?? parameters[name].default;
		// (each value once: a point of a study is calculated once)
		const list = Array.isArray(value) ? [...new Set(value as number[])].sort((a, b) => a - b) : null;
		values[name] = list ? (list.length === 1 ? list[0] : list) : value;
	}
	if (Buffer.byteLength(JSON.stringify(values)) > MAX_BYTES) return `The values of the parameters have more than ${MAX_BYTES / 1024 / 1024} MB`;
	const several = names.filter((name) => Array.isArray(values[name]));
	if (several.length === 0) return { values, fixed: values };
	if (!study) return `${several.join(", ")}: this calculation takes one value of each parameter, not a list`;
	const points = several.reduce((n, name) => n * (values[name] as number[]).length, 1);
	if (points > MAX_POINTS) return `The values of ${several.join(", ")} make ${points} calculations: at most ${MAX_POINTS}`;
	return {
		values,
		fixed: Object.fromEntries(Object.entries(values).filter(([name]) => !several.includes(name))),
		study: {
			name: "parameters",
			parameters: several.map((name) => {
				const { label, unit, default: value } = parameters[name];
				return { name, ...(label ? { label } : {}), ...(unit ? { units: unit } : {}), default: value };
			}),
			families: [{ name: "values", grid: Object.fromEntries(several.map((name) => [name, values[name]])) }],
		},
	};
};

// The values for a list of runs: a table is told by how many it has
export const briefValues = (values: ParameterValues | null): ParameterValues =>
	Object.fromEntries(Object.entries(values ?? {}).map(([name, v]) => [name, isObject(v) ? { table: Array.isArray(v.v) ? v.v.length : 0 } : v]));
