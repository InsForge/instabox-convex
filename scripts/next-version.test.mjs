import { describe, expect, test } from "vitest";
import { nextVersion, publishedVersions } from "./next-version.mjs";

describe("nextVersion", () => {
  test("a new line ships its first version", () => {
    expect(nextVersion("0.2.0", { "0.1.0": "aaa" })).toEqual({
      version: "0.2.0",
      tag: "latest",
      exists: false,
      fromCommit: false,
    });
  });

  test("a line already published ships its next patch", () => {
    expect(nextVersion("0.2.0", ["0.1.0", "0.2.0", "0.2.1"]).version).toBe("0.2.2");
    expect(nextVersion("0.2.5", ["0.2.0"]).version).toBe("0.2.5");
  });

  test("a line below the highest published one is refused", () => {
    expect(() => nextVersion("0.1.0", ["0.2.3"])).toThrow(/versions only go up/);
  });

  test("a prerelease ships as written, under next, once", () => {
    expect(nextVersion("0.3.0-rc.1", ["0.2.0"])).toMatchObject({ version: "0.3.0-rc.1", tag: "next", exists: false });
    expect(nextVersion("0.3.0-rc.1", ["0.3.0-rc.1"])).toMatchObject({ exists: true, fromCommit: false });
  });

  test("a commit already published reports its version, so a rerun only tags", () => {
    expect(nextVersion("0.2.0", { "0.2.0": "aaa", "0.2.1": "bbb" }, "bbb")).toEqual({
      version: "0.2.1",
      tag: "latest",
      exists: true,
      fromCommit: true,
    });
  });

  test("a version that is not major.minor.patch is refused", () => {
    expect(() => nextVersion("latest", [])).toThrow(/not major\.minor\.patch/);
  });
});

test("publishedVersions reads each version's gitHead from the registry", async () => {
  const fetch = async (url) => {
    expect(url).toBe("https://registry.example/@instabox-sh%2fconvex");
    return new Response(JSON.stringify({ versions: { "0.1.0": { gitHead: "aaa" }, "0.0.0-stage": {} } }));
  };
  expect(await publishedVersions("@instabox-sh/convex", { fetch, registry: "https://registry.example/" })).toEqual({
    "0.1.0": "aaa",
    "0.0.0-stage": undefined,
  });
  const missing = async () => new Response("", { status: 404 });
  expect(await publishedVersions("@instabox-sh/convex", { fetch: missing, registry: "https://registry.example" })).toEqual({});
});
