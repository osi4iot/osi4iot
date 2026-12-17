import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import FemStatusNotice, { femStatusText } from "./FemStatusNotice";

describe("FemStatusNotice", () => {
    it("tells how far a study went", () => {
        expect(femStatusText({ state: "running", done: 16, total: 40 })).toBe("Calculating: 16 of 40 points shown");
        expect(femStatusText({ state: "cancelled", done: 16, total: 40 })).toBe("The calculation was cancelled: 16 of 40 points shown");
        expect(femStatusText({ state: "timeout", done: 2, total: 9 })).toBe("The calculation took too long: 2 of 9 points shown");
    });

    it("says nothing of complete results", () => {
        expect(femStatusText(undefined)).toBeNull();
        expect(femStatusText({ state: "running" })).toBeNull();
        const { container } = render(<FemStatusNotice status={undefined} />);
        expect(container.firstChild).toBeNull();
    });

    it("is shown as a status", () => {
        render(<FemStatusNotice status={{ state: "running", done: 1, total: 4 }} />);
        expect(screen.getByRole("status").textContent).toContain("1 of 4 points");
    });
});
