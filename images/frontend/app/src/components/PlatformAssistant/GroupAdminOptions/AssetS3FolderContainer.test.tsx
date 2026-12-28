import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const auth = { accessToken: "a", refreshToken: "r" };
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth, useAuthDispatch: () => vi.fn(), logout: vi.fn() }));
vi.mock("../../../state", () => ({ useTable: () => [], reloadTable: vi.fn() }));
vi.mock("./CreateAssetS3Folder", () => ({ default: () => null }));
vi.mock("./EditAssetS3Folder", async () => {
    const { useAssetS3FoldersRowIndexToEdit } = await import("../../../contexts/assetS3FolderOptions");
    return { default: ({ assetS3Folders }: { assetS3Folders: { id: Id }[] }) => <pre>{assetS3Folders[useAssetS3FoldersRowIndexToEdit()].id}</pre> };
});

import { ModalProvider } from "react-modal-hook";
import { AssetS3FolderProvider } from "../../../contexts/assetS3FolderOptions";
import AssetS3FolderContainer from "./AssetS3FolderContainer";

const folder = (id: Id, version: number, isCurrent: string) => ({
    id, version, isCurrent, orgId: "1", groupId: "1", assetId: "1", folderName: "data", parquetFileCount: 1, parquetTotalMBytes: "1.00", parquetTotalBytes: 1, lastS3Storage: "-",
});

it("shows the current versions, and edits the right one although the earlier ones are not shown", () => {
    render(
        <ModalProvider>
            <AssetS3FolderProvider>
                <AssetS3FolderContainer assetS3Folders={[folder("5", 1, "No"), folder("6", 2, "Yes")] as never} refreshAssetS3Folders={vi.fn()} />
            </AssetS3FolderProvider>
        </ModalProvider>,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Show history" }));
    const cards = screen.getAllByRole("listitem");
    expect(cards.map((card) => within(card).queryAllByRole("button").length)).toEqual([3, 0]);
    fireEvent.click(within(cards[0]).getByRole("button", { name: "Edit" }));
    expect(document.querySelector("pre")!.textContent).toBe("6");
});
