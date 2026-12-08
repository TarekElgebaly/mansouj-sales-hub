/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import {
  buildDeliveryPayload,
  detailState,
  extractFees,
  feeFieldInventory,
  locationKey,
  matchLocation,
  normPhone,
  payloadProblems,
  type BostaLocation,
} from "@/lib/bosta";

const L = (d: string, dn: string, dar: string, c: string, car: string): BostaLocation => ({
  district_id: d,
  district_name: dn,
  district_name_ar: dar,
  city_id: c,
  city_name: c,
  city_name_ar: car,
});
const locs = [
  L("d1", "Nasr City", "مدينة نصر", "Cairo", "القاهرة"),
  L("d2", "Maadi", "المعادي", "Cairo", "القاهرة"),
  L("d3", "Sheikh Zayed", "الشيخ زايد", "Giza", "الجيزة"),
  L("d4", "Downtown", "وسط البلد", "Cairo", "القاهرة"),
  L("d5", "Downtown", "وسط البلد", "Alexandria", "الإسكندرية"),
];

describe("bosta helpers", () => {
  it("matches districts in Arabic or English, unambiguous only", () => {
    expect(matchLocation(locs, "Cairo", "Nasr City").match?.district_id).toBe("d1");
    expect(matchLocation(locs, "القاهره", "المعادى").match?.district_id).toBe("d2");
    // Province says Cairo but the district exists only in Giza → still unique
    expect(matchLocation(locs, "Cairo", "الشيخ زايد").match?.district_id).toBe("d3");
    // Same name in two cities → the province decides
    expect(matchLocation(locs, "Alexandria", "Downtown").match?.district_id).toBe("d5");
    // Province only → the employee picks among that city's districts
    const r = matchLocation(locs, "Cairo", "Cairo");
    expect(r.match).toBeNull();
    expect(r.candidates.map((c) => c.district_id).sort()).toEqual(["d1", "d2", "d4"]);
    expect(locationKey("القاهرة", "مدينة نصر")).toBe(locationKey("القاهره", "مدينه نصر"));
  });

  it("phones and validation", () => {
    expect(normPhone("+20 100 123 4567")).toBe("01001234567");
    expect(normPhone("٠١٠٠١٢٣٤٥٦٧")).toBe("01001234567");
    const ok = {
      order_number: "#1",
      name: "Mona Ali",
      phone: "01001234567",
      second_phone: null,
      province: "Cairo",
      city: "Maadi",
      address: "12 street 9",
      notes: null,
    };
    expect(payloadProblems(ok, 3000)).toEqual([]);
    expect(payloadProblems({ ...ok, phone: "123" }, 3000)).toContain("رقم الموبايل مش صحيح");
    expect(payloadProblems(ok, 30001)).toHaveLength(1);
  });

  it("builds the delivery with the outstanding COD and our webhook", () => {
    const p = buildDeliveryPayload({
      order: {
        order_number: "#6400",
        name: "Mona Ali Hassan",
        phone: "01001234567",
        second_phone: "01001234567",
        province: "Cairo",
        city: "Maadi",
        address: "x",
        notes: "call first",
      },
      items: [
        { name: "Jersey sheet", sku: "J1", qty: 2 },
        { name: "Throw", sku: "T", qty: 1 },
      ],
      cod: 1500,
      location: locs[1],
      webhookUrl: "https://app/x",
      webhookHeaders: { "X-Mansouj-Token": "t" },
    }) as any;
    expect(p.cod).toBe(1500);
    expect(p.businessReference).toBe("#6400");
    expect(p.receiver).toEqual({ firstName: "Mona", lastName: "Ali Hassan", phone: "01001234567" });
    expect(p.dropOffAddress).toMatchObject({ city: "Cairo", districtId: "d2" });
    expect(p.dropOffAddress.firstLine.length).toBeGreaterThan(5);
    expect(p.specs.packageDetails.itemsCount).toBe(3);
    expect(p.specs.packageDetails.description).not.toContain("Removed");
    expect(p.webhookCustomHeaders).toEqual({ "X-Mansouj-Token": "t" });
  });

  it("fees come only from verified fields; missing is null, never zero", () => {
    const d = {
      shipmentFees: 135,
      wallet: { cashCycle: { bosta_fees: 0 } },
      pricing: { returnFees: "30" },
    };
    expect(extractFees(d, [], [])).toBeNull();
    expect(extractFees(d, ["wallet.cashCycle.bosta_fees"], [])).toBeNull();
    expect(extractFees(d, ["shipmentFees"], ["pricing.returnFees"])).toEqual({
      shipping: 135,
      returnCharge: 30,
      source: "bosta:shipmentFees",
    });
    expect(extractFees({}, ["shipmentFees"], [])).toBeNull();
  });

  it("field inventory hides personal data", () => {
    const inv = feeFieldInventory({
      receiver: { phone: "010" },
      dropOffAddress: { firstLine: "x" },
      shipmentFees: 120,
      state: { code: 45 },
      notes: "n",
    });
    expect(inv).toEqual({ shipmentFees: 120, "state.code": 45 });
  });

  it("reads state and refusal from details", () => {
    expect(detailState({ state: { code: 47, exception: [{ code: 3 }, { code: 8 }] } })).toEqual({
      state: 47,
      exceptionCode: 8,
    });
    expect(detailState({ state: 45 })).toEqual({ state: 45, exceptionCode: null });
    // real shape seen on this account: returned after refusal
    expect(
      detailState({ state: { code: 46, lastExceptionCode: 8, exception: [{ code: 7 }] } }),
    ).toEqual({
      state: 46,
      exceptionCode: 8,
    });
  });

  it("verified fees come from the settled cash cycle (string amounts), not the estimate", () => {
    const settled = {
      shipmentFees: 207.9,
      wallet: { cashCycle: { bosta_fees: "237.01", deposited_amt: 5457.99, total_amount: 5695 } },
    };
    const notSettled = { shipmentFees: 254, wallet: { cashCycle: {} } };
    const fields = ["wallet.cashCycle.bosta_fees"];
    expect(extractFees(settled, fields, [])).toEqual({
      shipping: 237.01,
      returnCharge: null,
      source: "bosta:wallet.cashCycle.bosta_fees",
    });
    expect(extractFees(notSettled, fields, [])).toBeNull();
    expect(feeFieldInventory(settled)["wallet.cashCycle.bosta_fees"]).toBe(237.01);
  });
});
