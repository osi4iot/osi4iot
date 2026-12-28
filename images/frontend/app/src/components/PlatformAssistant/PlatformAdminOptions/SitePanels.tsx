// The forms of the side panel of Account admin → Sites: a site, a floor, a new file for them and what is deleted.
import { FC, FormEvent, ReactNode, useState } from "react";
import { Upload } from "lucide-react";
import FileDrop from "../../Tools/FileDrop";
import formatDateString from "../../../tools/formatDate";
import { pickLocalFiles } from "../../../tools/useFilePicker";
import { accountOffered, IAccount } from "../AccountAdminOptions/accountModel";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { GraphForm as Form } from "../GroupAdminOptions/GraphAssetForm";
import { useAdminApi } from "../Utils/useAdminApi";
import { fileSummary, floorLabel, FloorReport, reportLines, SiteKind } from "./sitesModel";

const ACCEPT = ".geojson,.json";

interface LoadedFile {
    name: string;
    date: string;
    text: string;
}

const FileField: FC<{ file: LoadedFile | null; onFile: (file: LoadedFile) => void; children?: ReactNode }> = ({ file, onFile, children }) => {
    const load = async (files: File[]) => {
        if (files.length) onFile({ name: files[0].name, date: formatDateString(files[0].lastModified as never), text: await files[0].text() });
    };
    return (
        <div style={{ position: "relative", display: "flex", flexDirection: "column", gap: 8 }}>
            <button type="button" onClick={() => void pickLocalFiles(ACCEPT, false).then(load)}>
                <Upload size={14} /> {file ? "Choose another file" : "Choose the GeoJSON file"}
            </button>
            {file && <span style={{ wordBreak: "break-word" }}>{file.name}</span>}
            {children}
            <FileDrop accept={ACCEPT} onFiles={(files) => void load(files)} hintStyle={{ margin: 0 }} />
        </div>
    );
};

const Problem: FC<{ text: string | null }> = ({ text }) =>
    text ? (
        <span className="error" role="alert">
            {text}
        </span>
    ) : null;

const ADDRESS = [
    ["address", "Address"],
    ["city", "City"],
    ["zipCode", "Zip code"],
    ["state", "State"],
    ["country", "Country"],
] as const;

export const SiteForm: FC<{
    site: IBuilding | null;
    // of a new one: those it may be of, and the one it is offered
    accounts?: IAccount[];
    accountId?: number | null;
    // accountId: that of a new site, when it was asked
    onDone: (name: string, accountId?: number) => void;
    onCancel: () => void;
}> = ({ site, accounts = [], accountId, onDone, onCancel }) => {
    const { send } = useAdminApi();
    const [account, setAccount] = useState(accountOffered(accounts, accountId));
    const [kind, setKind] = useState<SiteKind>(site?.kind ?? "building");
    const [values, setValues] = useState({
        name: site?.name ?? "",
        address: site?.address ?? "",
        city: site?.city ?? "",
        zipCode: site?.zipCode ?? "",
        state: site?.state ?? "",
        country: site?.country ?? "",
    });
    const [file, setFile] = useState<LoadedFile | null>(null);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const summary = file ? fileSummary(file.text, kind) : null;
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const data = { ...values, name: values.name.trim() };
        const answer = site
            ? await send("patch", `building/${site.id}`, data)
            : await send("post", "building", {
                  ...data,
                  ...(account !== undefined && { accountId: account }),
                  kind,
                  longitude: 0,
                  latitude: 0,
                  geoJsonData: file!.text,
                  buildingFileName: file!.name,
                  buildingFileLastModifDate: file!.date,
              });
        setBusy(false);
        if (answer.problem) setProblem(answer.problem);
        else onDone(data.name, account);
    };
    const title = site ? `Edit ${site.name}` : "New site";
    return (
        <Form onSubmit={(e) => void submit(e)} aria-label={title}>
            <h2>{title}</h2>
            {!site && (
                <>
                    {accounts.length > 0 && (
                        <label>
                            Account
                            <select value={account ?? ""} onChange={(e) => setAccount(Number(e.target.value))}>
                                {account === undefined && <option value="">Choose the account</option>}
                                {accounts.map((a) => (
                                    <option key={a.id} value={a.id}>
                                        {a.name}
                                    </option>
                                ))}
                            </select>
                        </label>
                    )}
                    <label>
                        Kind
                        <select value={kind} onChange={(e) => setKind(e.target.value as SiteKind)}>
                            <option value="building">Building: with floors</option>
                            <option value="land">Land: a field, a yard, a car park…</option>
                        </select>
                    </label>
                </>
            )}
            <label>
                Name
                <input value={values.name} maxLength={190} onChange={(e) => setValues({ ...values, name: e.target.value })} />
            </label>
            {ADDRESS.map(([key, label]) => (
                <label key={key}>
                    {label}
                    <input value={values[key]} maxLength={key === "zipCode" ? 50 : 255} onChange={(e) => setValues({ ...values, [key]: e.target.value })} />
                </label>
            ))}
            {!site && (
                <FileField file={file} onFile={setFile}>
                    <p>
                        {kind === "building"
                            ? "The outline of the building, or the whole building: each feature with the properties kind (building, floor or space), floor (its number) and name."
                            : "The outline of the land and its spaces, each one with its name in the property name."}
                    </p>
                    {summary && <span className={summary.ok ? undefined : "error"}>{summary.text}</span>}
                </FileField>
            )}
            <Problem text={problem} />
            <div className="buttons">
                <button type="button" onClick={onCancel}>
                    Cancel
                </button>
                <button type="submit" disabled={busy || !values.name.trim() || (!site && (!summary?.ok || (accounts.length > 0 && account === undefined)))}>
                    {site ? "Save" : "Create"}
                </button>
            </div>
        </Form>
    );
};

export const FloorForm: FC<{ site: IBuilding; floor: IFloor | null; taken: number[]; onDone: (floorNumber: number) => void; onCancel: () => void }> = ({
    site,
    floor,
    taken,
    onDone,
    onCancel,
}) => {
    const { send } = useAdminApi();
    const [number, setNumber] = useState(String(floor?.floorNumber ?? (taken.length ? Math.max(...taken) + 1 : 0)));
    const [name, setName] = useState(floor?.name ?? "");
    const [file, setFile] = useState<LoadedFile | null>(null);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const floorNumber = number.trim() === "" ? NaN : Number(number);
    const repeated = taken.includes(floorNumber) && floorNumber !== floor?.floorNumber;
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const data = { floorNumber, name: name.trim() };
        const answer = floor
            ? await send("patch", `building_floor/${floor.id}`, data)
            : await send("post", "building_floor", {
                  ...data,
                  buildingId: site.id,
                  geoJsonData: file!.text,
                  floorFileName: file!.name,
                  floorFileLastModifDate: file!.date,
              });
        setBusy(false);
        if (answer.problem) setProblem(answer.problem);
        else onDone(floorNumber);
    };
    const title = floor ? `Edit ${floorLabel(floor)}` : `New floor of ${site.name}`;
    return (
        <Form onSubmit={(e) => void submit(e)} aria-label={title}>
            <h2>{title}</h2>
            {site.kind !== "land" && (
                <label>
                    Floor number (0, the ground floor; negative, underground)
                    <input type="number" step={1} value={number} onChange={(e) => setNumber(e.target.value)} />
                </label>
            )}
            <label>
                Name (optional)
                <input value={name} maxLength={80} placeholder="Ground floor" onChange={(e) => setName(e.target.value)} />
            </label>
            {!floor && (
                <FileField file={file} onFile={setFile}>
                    <p>The outline of the floor and its spaces, each one with its name in the property name.</p>
                </FileField>
            )}
            <Problem text={repeated ? `The building already has a floor ${floorNumber}` : problem} />
            <div className="buttons">
                <button type="button" onClick={onCancel}>
                    Cancel
                </button>
                <button type="submit" disabled={busy || !Number.isInteger(floorNumber) || repeated || (!floor && !file)}>
                    {floor ? "Save" : "Create"}
                </button>
            </div>
        </Form>
    );
};

// A new file for a site or for one of its floors: first what it changes, and then it is uploaded
export const UploadForm: FC<{ site: IBuilding; floor: IFloor | null; onDone: () => void; onCancel: () => void }> = ({ site, floor, onDone, onCancel }) => {
    const { send } = useAdminApi();
    const [file, setFile] = useState<LoadedFile | null>(null);
    const [report, setReport] = useState<{ lines: string[]; used: boolean } | null>(null);
    const [accepted, setAccepted] = useState(false);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const check = async (loaded: LoadedFile) => {
        setFile(loaded);
        setReport(null);
        setAccepted(false);
        setProblem(null);
        setBusy(true);
        const answer = await send<{ floors: FloorReport[] }>("post", `building_geojson/${site.id}/check`, {
            geoJsonData: loaded.text,
            ...(floor ? { floorNumber: floor.floorNumber } : {}),
        });
        setBusy(false);
        if (answer.problem) setProblem(answer.problem);
        else setReport(reportLines(answer.data!.floors, site.kind));
    };
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const answer = floor
            ? await send("patch", `building_floor/${floor.id}`, {
                  geoJsonData: file!.text,
                  floorFileName: file!.name,
                  floorFileLastModifDate: file!.date,
                  confirm: accepted,
              })
            : await send("patch", `building/${site.id}`, {
                  geoJsonData: file!.text,
                  buildingFileName: file!.name,
                  buildingFileLastModifDate: file!.date,
                  confirm: accepted,
              });
        setBusy(false);
        if (answer.problem) setProblem(answer.problem);
        else onDone();
    };
    const title = `New file of ${floor ? `${floorLabel(floor)}, ${site.name}` : site.name}`;
    return (
        <Form onSubmit={(e) => void submit(e)} aria-label={title}>
            <h2>{title}</h2>
            <p>
                {floor || site.kind === "land"
                    ? "The spaces that are still in the file keep their name, their groups and their assets."
                    : "The outline of the building, or the whole building with its floors. The floors the file does not have are left as they are."}
            </p>
            <FileField file={file} onFile={(f) => void check(f)} />
            {report && (
                <>
                    <span>{report.lines.length ? "What changes:" : "Only the outline of the building changes."}</span>
                    {report.lines.length > 0 && (
                        <ul style={{ margin: 0, paddingLeft: 18, maxHeight: 260, overflow: "auto" }}>
                            {report.lines.map((line) => (
                                <li key={line}>{line}</li>
                            ))}
                        </ul>
                    )}
                </>
            )}
            {report?.used && (
                <label style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                    <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
                    Remove also the spaces in use: their groups lose them, and their assets keep only their position
                </label>
            )}
            <Problem text={problem} />
            <div className="buttons">
                <button type="button" onClick={onCancel}>
                    Cancel
                </button>
                <button type="submit" disabled={busy || !report || (report.used && !accepted)}>
                    Upload
                </button>
            </div>
        </Form>
    );
};

// A site or a floor deleted: if it is in use, admin_api says by whom and it is asked again
export const DeleteForm: FC<{ title: string; text: string; path: string; onDone: () => void; onCancel: () => void }> = ({ title, text, path, onDone, onCancel }) => {
    const { send } = useAdminApi();
    const [busy, setBusy] = useState(false);
    const [answer, setAnswer] = useState<{ problem: string; used: boolean } | null>(null);
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const { problem, status } = await send("delete", answer?.used ? `${path}?confirm=true` : path);
        setBusy(false);
        if (problem) setAnswer({ problem, used: status === 409 });
        else onDone();
    };
    return (
        <Form onSubmit={(e) => void submit(e)} aria-label={title}>
            <h2>{title}</h2>
            <p>{text}</p>
            <Problem text={answer?.problem ?? null} />
            {answer?.used && <p>If it is deleted, those groups lose it and those assets keep only their position.</p>}
            <div className="buttons">
                <button type="button" onClick={onCancel}>
                    Cancel
                </button>
                <button type="submit" className="error" disabled={busy || (!!answer && !answer.used)}>
                    {answer?.used ? "Delete anyway" : "Delete"}
                </button>
            </div>
        </Form>
    );
};
