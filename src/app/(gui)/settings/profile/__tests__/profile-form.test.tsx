// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ProfileForm } from "../profile-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

describe("ProfileForm", () => {
  it("says the email is the sign-in address, without sending anyone to an admin (#238)", () => {
    render(
      <ProfileForm
        userId="u-1"
        email="ada@example.org"
        initial={{ first_name: "Ada", last_name: "Byron", phone: null }}
      />
    );
    expect((screen.getByLabelText(/^Email$/i) as HTMLInputElement).readOnly).toBe(true);
    expect(screen.getByText("Your sign-in address. It can't be changed in MGM.")).toBeDefined();
    expect(screen.queryByText(/contact admin/i)).toBeNull();
  });
});
