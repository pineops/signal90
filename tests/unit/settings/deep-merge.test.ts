import { describe, expect, test } from "vitest";
import { deepMerge } from "@/domain/settings/settings";

describe("deepMerge", () => {
  test("a __proto__, constructor or prototype key in a patch is ignored", () => {
    const patch = JSON.parse('{"agency":{"__proto__":{"injected":true},"constructor":{"injected":true},"prototype":{"injected":true},"name":"Anytown"}}');
    const out = deepMerge({ agency: { name: "Old" } }, patch);
    const agency = out.agency as Record<string, unknown>;
    expect(agency.name).toBe("Anytown");
    expect(agency.injected).toBeUndefined();
    expect(Object.getPrototypeOf(agency)).toBe(Object.prototype);
    expect(Object.keys(agency)).toEqual(["name"]);
  });
});
