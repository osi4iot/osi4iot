// "Calculate on the server" in the Files tab of the 3D model settings (docs/fem_runner.md, 9.3): an Editor sends a FEM
// model written as JSON (the format of fem_solver) or a study to fem_runner, whose results go to a FEM model of the
// slide; below, the latest FEM jobs of the digital twin, which are read again while one is waiting or calculating.
import { FC, useCallback, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { Ban, Server, Upload } from "lucide-react";
import { toast } from "react-toastify";
import { SecondaryButton, panelColors as c } from "./controls";
import { Block, NameInput } from "./ModelFilesTab";
import { DEFAULT_FEM_MODEL, FEM_MODEL_NAME } from "../Main/femModels";
import type { ApiAuth } from "../Workspace/viewerLayoutApi";
import type { SlideRef } from "../Workspace/viewerDataApi";
import {
    FEM_JOB_ACTIVE,
    FemJob,
    cancelFemJob,
    femJobError,
    femJobSummary,
    listFemJobs,
    readFemJobInput,
    submitFemJob,
} from "../Workspace/femJobsApi";

const Jobs = styled.ul`
    list-style: none;
    margin: 10px 0 0;
    padding: 0;
    font-size: 12px;

    li {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 6px 0;
        border-top: 1px solid ${c.border};
    }
    .what {
        flex: 1;
        min-width: 0;
        color: ${c.text};
        overflow-wrap: anywhere;
    }
    .how {
        display: block;
        color: ${c.textMuted};
    }
    .error {
        display: block;
        color: #ff8a95;
    }
    button {
        width: auto;
        height: 26px;
        padding: 0 8px;
    }
`;

// how often the list is read again: often while a job goes on
const ACTIVE_MS = 5000;
const IDLE_MS = 60000;

export interface FemJobsBlockProps {
    // the slide (or frame of its canvas) whose FEM model takes the results
    slide: SlideRef;
    auth: ApiAuth;
}

const kindText: Record<string, string> = { viewer: "model", solve: "solve", parametric: "parametric study", reduced: "reduced model" };

export const FemJobsBlock: FC<FemJobsBlockProps> = ({ slide, auth }) => {
    const input = useRef<HTMLInputElement>(null);
    const [fem, setFem] = useState("");
    const [jobs, setJobs] = useState<FemJob[] | null>(null);
    const [sending, setSending] = useState(false);
    const [cancelling, setCancelling] = useState<string | null>(null);
    const { groupId, digitalTwinId } = slide;

    const read = useCallback(async () => {
        try {
            setJobs(await listFemJobs({ groupId, digitalTwinId }, auth));
        } catch {
            // read again in the next turn
        }
    }, [groupId, digitalTwinId, auth]);

    const active = (jobs ?? []).some((j) => FEM_JOB_ACTIVE.includes(j.state));
    useEffect(() => {
        void read();
        const timer = setInterval(() => void read(), active ? ACTIVE_MS : IDLE_MS);
        return () => clearInterval(timer);
    }, [read, active]);

    const femValid = fem === "" || FEM_MODEL_NAME.test(fem);
    const send = async (file: File) => {
        const parsed = readFemJobInput(await file.text());
        if ("error" in parsed) {
            toast.error(`${file.name}: ${parsed.error}`);
            return;
        }
        setSending(true);
        try {
            const job = await submitFemJob({ ...slide, fem: fem || DEFAULT_FEM_MODEL }, parsed, 0, auth);
            toast.success(`${file.name} sent to the server: its results will appear in the slide when it ends`);
            setJobs((list) => [job, ...(list ?? []).filter((j) => j.id !== job.id)]);
        } catch (error) {
            toast.error(`Not sent: ${femJobError(error)}`);
        } finally {
            setSending(false);
        }
    };
    const cancel = async (job: FemJob) => {
        setCancelling(job.id);
        try {
            const updated = await cancelFemJob(groupId, job.id, auth);
            setJobs((list) => (list ?? []).map((j) => (j.id === updated.id ? updated : j)));
        } catch (error) {
            toast.error(`Not cancelled: ${femJobError(error)}`);
        } finally {
            setCancelling(null);
        }
    };

    return (
        <Block aria-label="Calculate on the server">
            <h3>
                <Server aria-hidden="true" />
                Calculate on the server
            </h3>
            <p className="detail">
                A FEM model written as JSON (the format of fem_solver), or a study ({"{"}study, points{"}"} or {"{"}cases{"}"}), is calculated
                on the server, as long as it takes; its results go to the FEM model of this slide.
            </p>
            <NameInput
                type="text"
                aria-label="FEM model that takes the results"
                placeholder={DEFAULT_FEM_MODEL}
                value={fem}
                aria-invalid={!femValid}
                onChange={(e) => setFem(e.target.value.trim())}
            />
            <div className="actions">
                <SecondaryButton
                    type="button"
                    disabled={sending || !femValid}
                    onClick={() => input.current?.click()}
                    title="Choose a .json file with a FEM model or a study"
                >
                    <Upload aria-hidden="true" />
                    {sending ? "Sending…" : "Calculate"}
                </SecondaryButton>
            </div>
            <input
                ref={input}
                type="file"
                accept=".json"
                hidden
                data-testid="fem-job-file"
                onChange={(e) => {
                    const picked = e.target.files?.[0];
                    e.target.value = "";
                    if (picked) void send(picked);
                }}
            />
            {jobs && jobs.length > 0 && (
                <Jobs aria-label="FEM jobs of the digital twin">
                    {jobs.map((job) => (
                        <li key={job.id}>
                            <span className="what">
                                {kindText[job.kind] ?? job.kind}
                                {job.slide ? ` → ${job.slide}${job.fem ? ` / ${job.fem}` : ""}` : ""} ·{" "}
                                {new Date(job.createdAt).toLocaleString()}
                                {job.userName ? ` · ${job.userName}` : ""}
                                <span className="how">{femJobSummary(job)}</span>
                                {job.error && <span className="error">{job.error}</span>}
                                {job.saveError && <span className="error">{job.saveError}</span>}
                            </span>
                            {FEM_JOB_ACTIVE.includes(job.state) && (
                                <SecondaryButton
                                    type="button"
                                    className="danger"
                                    disabled={cancelling === job.id}
                                    aria-label={`Cancel the FEM job ${job.id}`}
                                    onClick={() => void cancel(job)}
                                >
                                    <Ban aria-hidden="true" />
                                    Cancel
                                </SecondaryButton>
                            )}
                        </li>
                    ))}
                </Jobs>
            )}
            {jobs && jobs.length === 0 && <p className="detail">No calculations yet.</p>}
        </Block>
    );
};

export default FemJobsBlock;
