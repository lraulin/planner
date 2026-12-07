import { describe, expect, it } from "vitest";
import { googleSocialProviderConfig } from "./googleProvider";

describe("googleSocialProviderConfig", () => {
  it("keeps Google social sign-up closed (invite gate)", () => {
    const config = googleSocialProviderConfig("client-id", "client-secret");
    // emailAndPassword.disableSignUp does not cover this path; these flags do.
    expect(config.disableSignUp).toBe(true);
    expect(config.disableImplicitSignUp).toBe(true);
  });

  it("requests offline access and re-consent so refresh tokens keep working", () => {
    const config = googleSocialProviderConfig("client-id", "client-secret");
    expect(config.accessType).toBe("offline");
    expect(config.prompt).toBe("consent");
  });
});
