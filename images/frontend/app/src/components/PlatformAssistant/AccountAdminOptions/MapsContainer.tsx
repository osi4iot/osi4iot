// Account admin → Maps: the base maps of the account chosen, which its groups show in their Map panels. The platform cuts
// each one out of a map of the world (OpenStreetMap) and keeps it in its bucket, in the folder of the account.
import { FC, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Form, Formik } from "formik";
import { CalendarClock, HardDrive, Layers, Map as MapIcon, MoveDiagonal, RotateCw, Trash2 } from "lucide-react";
import { toast } from "react-toastify";
import styled from "styled-components";
import { usePersistentState, useTable } from "../../../state";
import FormButtons from "../../Tools/FormButtons";
import FormikControl from "../../Tools/FormikControl";
import FormTitle from "../../Tools/FormTitle";
import { ControlsContainer, FormCard } from "../../Tools/FormTools";
import Loader from "../../Tools/Loader";
import { panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import type { IBuilding } from "../TableColumns/buildingsColumns";
import CardList, { CardSort, CardView } from "../Utils/CardList";
import { CardButton } from "../Utils/cardActions";
import { byText, CARD_COLORS } from "../Utils/cardModel";
import { useAdminApi } from "../Utils/useAdminApi";
import { ACCOUNT_CHOSEN, customerAccounts, IAccount } from "./accountModel";
import { AccountBaseMap, beingMade, BOX, boxOfInput, MapInput, mapSchema, MAX_TILES, MAX_ZOOM, progressText, sizeOfBox, sizeText, tilesOf } from "./baseMapsModel";
import ConfirmDelete from "./ConfirmDelete";

const POLL_MS = 4000;

const Hint = styled.p`
    margin: 0 0 12px 3px;
    font-size: 12px;
    color: ${c.textMuted};

    &.error {
        color: ${c.danger};
    }
`;

const SORTS: CardSort<AccountBaseMap>[] = [
    { label: "Name", compare: byText((m) => m.name) },
    { label: "Newest first", compare: (a, b) => (b.job?.requested ?? b.map?.created ?? "").localeCompare(a.job?.requested ?? a.map?.created ?? "") },
];

const kmText = (km: number) => (km < 10 ? km.toFixed(1) : Math.round(km).toLocaleString("en"));

const NewMap: FC<{ account: IAccount; sites: IBuilding[]; taken: string[]; onDone: () => void; onCancel: () => void }> = ({ account, sites, taken, onDone, onCancel }) => {
    const { send } = useAdminApi();
    const [busy, setBusy] = useState(false);
    const initial: MapInput = { name: "", area: sites[0]?.id ?? BOX, margin: 2, box: "", maxZoom: MAX_ZOOM };
    const areas = [...sites.map((s) => ({ label: `Around ${s.name}`, value: s.id })), { label: "A box, by its coordinates", value: BOX }];
    const schema = useMemo(() => mapSchema(taken), [taken]);
    const save = async (values: MapInput) => {
        const bounds = boxOfInput(values, sites);
        if (!bounds) return;
        setBusy(true);
        const answer = await send("post", `account/${account.id}/base_maps`, { name: values.name, bounds, maxZoom: Number(values.maxZoom) });
        setBusy(false);
        if (answer.problem) return void toast.error(answer.problem);
        toast.success(answer.data?.message);
        onDone();
    };
    return (
        <>
            <FormTitle isSubmitting={busy}>New map of {account.name}</FormTitle>
            <FormCard>
                <Formik initialValues={initial} validationSchema={schema} onSubmit={save}>
                    {(formik) => {
                        const { values } = formik;
                        const box = boxOfInput(values, sites);
                        const zoom = values.maxZoom === "" ? NaN : Number(values.maxZoom);
                        const tiles = box && Number.isInteger(zoom) && zoom >= 0 && zoom <= MAX_ZOOM ? tilesOf(box, zoom) : null;
                        const tooBig = tiles !== null && tiles > MAX_TILES;
                        return (
                            <Form>
                                <ControlsContainer>
                                    <FormikControl control="input" label="Name" name="name" type="text" autoFocus />
                                    <FormikControl control="select" label="Area" name="area" options={areas} type="text" />
                                    {values.area === BOX ? (
                                        <FormikControl control="input" label="Box: west, south, east, north (degrees)" name="box" type="text" />
                                    ) : (
                                        <FormikControl control="input" label="Margin around the site (km)" name="margin" type="text" />
                                    )}
                                    <FormikControl control="input" label={`Last zoom (up to ${MAX_ZOOM}, that of the streets and buildings)`} name="maxZoom" type="text" />
                                    {box && tiles !== null && (
                                        <Hint className={tooBig ? "error" : undefined} role={tooBig ? "alert" : undefined}>
                                            {sizeOfBox(box).map(kmText).join(" × ")} km, {tiles.toLocaleString("en")} tiles.
                                            {tooBig && ` It is too big (at most ${MAX_TILES.toLocaleString("en")} tiles): make it smaller or lower its last zoom.`}
                                        </Hint>
                                    )}
                                </ControlsContainer>
                                <FormButtons
                                    onCancel={(e: { preventDefault: () => void }) => {
                                        e.preventDefault();
                                        onCancel();
                                    }}
                                    isValid={formik.isValid && box !== null && !tooBig}
                                    isSubmitting={busy}
                                />
                            </Form>
                        );
                    }}
                </Formik>
            </FormCard>
        </>
    );
};

const MapsContainer: FC<{ accounts: IAccount[] }> = ({ accounts: all }) => {
    const { send } = useAdminApi();
    const accounts = useMemo(() => customerAccounts(all), [all]);
    const [chosen, setChosen] = usePersistentState<number | null>(ACCOUNT_CHOSEN, null);
    const account = accounts.find((a) => a.id === chosen) ?? accounts[0];
    const accountId = account?.id;
    const allSites = useTable("buildings") as IBuilding[];
    const sites = useMemo(() => allSites.filter((s) => s.accountId === accountId), [allSites, accountId]);
    // (with its account: the answer of one chosen before is not shown as that of another)
    const [loaded, setLoaded] = useState<{ accountId: number; maps: AccountBaseMap[] } | null>(null);
    const [adding, setAdding] = useState(false);
    const [version, setVersion] = useState(0);
    const refresh = useCallback(() => setVersion((n) => n + 1), []);
    // (a problem is said once, not at each read while a map is made)
    const said = useRef(false);

    useEffect(() => {
        if (accountId === undefined) return;
        let mounted = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let making = false;
        const read = async () => {
            const answer = await send<AccountBaseMap[]>("get", `account/${accountId}/base_maps`);
            if (!mounted) return;
            if (answer.problem) {
                if (!said.current) toast.error(answer.problem);
                said.current = true;
                // what was read stays
                setLoaded((now) => (now?.accountId === accountId ? now : { accountId, maps: [] }));
            } else {
                making = answer.data?.some(beingMade) ?? false;
                said.current = false;
                setLoaded({ accountId, maps: answer.data ?? [] });
            }
            if (making) timer = setTimeout(() => void read(), POLL_MS);
        };
        void read();
        return () => {
            mounted = false;
            clearTimeout(timer);
        };
    }, [send, accountId, version]);

    const card = useCallback(
        (m: AccountBaseMap): CardView => {
            const making = beingMade(m);
            const again = async () => {
                const answer = await send("post", `account/${accountId}/base_maps`, { name: m.name, bounds: m.bounds, maxZoom: m.maxZoom, replace: true });
                if (answer.problem) toast.error(answer.problem);
                else toast.success(answer.data?.message);
                refresh();
            };
            const state = making
                ? { label: m.map ? "Being updated" : "Being made", color: CARD_COLORS.blue }
                : m.job
                  ? { label: "Failed", color: CARD_COLORS.red }
                  : { label: "Ready", color: CARD_COLORS.green };
            return {
                title: m.name,
                subtitle: progressText(m) ?? undefined,
                icon: <MapIcon size={20} />,
                color: CARD_COLORS.teal,
                tags: [state],
                error: m.job?.status === "failed" ? m.job.error : undefined,
                lines: [
                    { icon: <MoveDiagonal size={14} />, text: `${sizeOfBox(m.bounds).map(kmText).join(" × ")} km` },
                    { icon: <Layers size={14} />, text: `Up to zoom ${m.maxZoom}` },
                    { icon: <HardDrive size={14} />, text: m.map && sizeText(m.map.bytes) },
                    { icon: <CalendarClock size={14} />, text: m.map && new Date(m.map.created).toLocaleDateString() },
                ],
                details: [{ label: "West, south, east, north", value: m.bounds.join(", ") }],
                actions: (
                    <>
                        {!making && (
                            <CardButton type="button" onClick={() => void again()}>
                                <RotateCw size={14} /> {m.job ? "Try again" : "Update"}
                            </CardButton>
                        )}
                        <ConfirmDelete
                            path={`account/${accountId}/base_map/${m.name}`}
                            title="DELETE MAP"
                            question={`Are you sure to delete the map ${m.name}?`}
                            consequences="The Map panels of this account that show it are left without a base map."
                            onDone={refresh}
                        >
                            <Trash2 size={14} /> Delete
                        </ConfirmDelete>
                    </>
                ),
            };
        },
        [send, accountId, refresh],
    );

    const taken = useMemo(() => loaded?.maps.map((m) => m.name) ?? [], [loaded]);

    if (!account) return <Hint>The maps are of the accounts of the customers: the administrator of the platform makes them in Platform admin → Accounts.</Hint>;
    if (adding)
        return (
            <NewMap
                account={account}
                sites={sites}
                taken={taken}
                onCancel={() => setAdding(false)}
                onDone={() => {
                    setAdding(false);
                    refresh();
                }}
            />
        );
    if (loaded?.accountId !== accountId) return <Loader />;
    return (
        <CardList
            title={`Maps of ${account.name}`}
            hint="The base maps that the Map panels of its groups can show. © OpenStreetMap contributors."
            items={loaded.maps}
            keyOf={(m) => m.name}
            card={card}
            sorts={SORTS}
            itemName="map"
            reload={refresh}
            onCreate={() => setAdding(true)}
            extraButtons={
                accounts.length > 1 && (
                    <select aria-label="Account" value={accountId} onChange={(e) => setChosen(Number(e.target.value))}>
                        {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                                {a.name}
                            </option>
                        ))}
                    </select>
                )
            }
        />
    );
};

export default MapsContainer;
