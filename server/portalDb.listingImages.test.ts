import { beforeEach, describe, expect, it, vi } from "vitest";

const { getDbMock } = vi.hoisted(() => ({ getDbMock: vi.fn() }));
vi.mock("./db", () => ({ getDb: getDbMock }));

import {
  marketplaceListingImages,
  marketplaceListings,
} from "../drizzle/schema";
import {
  associateListingImage,
  getListingImagesByListingIds,
  publicListings,
  supplierListings,
} from "./portalDb";

type TestState = {
  listings: Array<Record<string, any>>;
  images: Array<Record<string, any>>;
  inserts: Array<Record<string, any>>;
  locks: Array<{ table: unknown; lock: string }>;
};

class SelectBuilder {
  private source: unknown;

  constructor(
    private readonly state: TestState,
    private readonly selection?: Record<string, unknown>,
  ) {}

  from(source: unknown) {
    this.source = source;
    return this;
  }

  innerJoin() {
    return this;
  }

  where() {
    return this;
  }

  orderBy() {
    return this;
  }

  limit() {
    return this;
  }

  for(lock: string) {
    this.state.locks.push({ table: this.source, lock });
    return this;
  }

  then(resolve: (rows: unknown[]) => unknown, reject?: (error: unknown) => unknown) {
    const rows =
      this.source === marketplaceListings
        ? [...this.state.listings]
        : this.source === marketplaceListingImages
          ? [...this.state.images]
          : [];
    return Promise.resolve(rows).then(resolve, reject);
  }
}

class InsertBuilder {
  private valuesToWrite: Record<string, unknown> = {};

  constructor(private readonly state: TestState) {}

  values(values: Record<string, unknown>) {
    this.valuesToWrite = values;
    return this;
  }

  then(resolve: (result: unknown) => unknown) {
    this.state.inserts.push(this.valuesToWrite);
    this.state.images.push({
      ...this.valuesToWrite,
      id: this.state.images.length + 1,
    });
    return Promise.resolve(resolve({}));
  }
}

function installDatabase(state: TestState) {
  const tx = {
    select: (selection?: Record<string, unknown>) =>
      new SelectBuilder(state, selection),
    insert: () => new InsertBuilder(state),
  };
  getDbMock.mockResolvedValue({
    select: tx.select,
    transaction: (callback: (transaction: typeof tx) => Promise<unknown>) =>
      callback(tx),
  });
}

function listing(id: number, supplierId: number, imageUrl: string | null = null) {
  return {
    id,
    supplierId,
    title: `Listing ${id}`,
    category: "Bales",
    grade: "A",
    description: "Test listing",
    imageUrl,
    baleOrigin: "Lagos",
    weightKg: "10.00",
    quantityAvailable: 4,
    price: "100.00",
    currency: "NGN",
    location: "Lagos",
    status: "published",
    createdAt: new Date(),
  };
}

function image(
  id: number,
  listingId: number,
  displayOrder: number,
  storageKey: string,
) {
  return { id, listingId, displayOrder, storageKey };
}

function makeState(): TestState {
  return { listings: [], images: [], inserts: [], locks: [] };
}

beforeEach(() => getDbMock.mockReset());

describe("marketplace listing images", () => {
  it("rejects association when the authenticated supplier does not own the listing", async () => {
    const state = makeState();
    state.listings = [listing(10, 8)];
    installDatabase(state);

    await expect(
      associateListingImage(10, 9, "marketplace/suppliers/9/upload.jpg"),
    ).rejects.toThrow("Listing not found or does not belong to this supplier.");
    expect(state.inserts).toHaveLength(0);
    expect(state.locks).toContainEqual({
      table: marketplaceListings,
      lock: "update",
    });
  });

  it("rejects a sixth image", async () => {
    const state = makeState();
    state.listings = [listing(10, 9)];
    state.images = Array.from({ length: 5 }, (_, displayOrder) =>
      image(
        displayOrder + 1,
        10,
        displayOrder,
        `marketplace/suppliers/9/${displayOrder}.jpg`,
      ),
    );
    installDatabase(state);

    await expect(
      associateListingImage(10, 9, "marketplace/suppliers/9/sixth.jpg"),
    ).rejects.toThrow("no more than five images");
    expect(state.inserts).toHaveLength(0);
  });

  it("counts a legacy cover toward the five-image limit", async () => {
    const state = makeState();
    const legacyCover = "https://legacy.example/cover.jpg";
    state.listings = [listing(10, 9, legacyCover)];
    state.images = Array.from({ length: 3 }, (_, displayOrder) =>
      image(
        displayOrder + 1,
        10,
        displayOrder,
        `marketplace/suppliers/9/${displayOrder}.jpg`,
      ),
    );
    installDatabase(state);

    await expect(
      associateListingImage(10, 9, "marketplace/suppliers/9/fourth.jpg"),
    ).resolves.toMatchObject({
      images: [
        legacyCover,
        "/marketplace-images/marketplace/suppliers/9/0.jpg",
        "/marketplace-images/marketplace/suppliers/9/1.jpg",
        "/marketplace-images/marketplace/suppliers/9/2.jpg",
        "/marketplace-images/marketplace/suppliers/9/fourth.jpg",
      ],
    });
    await expect(
      associateListingImage(10, 9, "marketplace/suppliers/9/sixth.jpg"),
    ).rejects.toThrow("no more than five images");
    expect(state.inserts).toHaveLength(1);
  });

  it("assigns the next sequential display order and returns gallery URLs", async () => {
    const state = makeState();
    state.listings = [listing(10, 9)];
    state.images = [
      image(1, 10, 0, "marketplace/suppliers/9/first.jpg"),
      image(2, 10, 1, "marketplace/suppliers/9/second.webp"),
    ];
    installDatabase(state);

    await expect(
      associateListingImage(10, 9, "marketplace/suppliers/9/third.png"),
    ).resolves.toEqual({
      displayOrder: 2,
      images: [
        "/marketplace-images/marketplace/suppliers/9/first.jpg",
        "/marketplace-images/marketplace/suppliers/9/second.webp",
        "/marketplace-images/marketplace/suppliers/9/third.png",
      ],
      imageUrl: "/marketplace-images/marketplace/suppliers/9/first.jpg",
    });
    expect(state.inserts).toEqual([
      { listingId: 10, storageKey: "marketplace/suppliers/9/third.png", displayOrder: 2 },
    ]);
    expect(state.locks).toContainEqual({
      table: marketplaceListingImages,
      lock: "update",
    });
  });

  it("retrieves images for multiple listings in display order", async () => {
    const state = makeState();
    state.images = [
      image(2, 10, 1, "marketplace/suppliers/9/second.jpg"),
      image(3, 11, 0, "marketplace/suppliers/8/only.webp"),
      image(1, 10, 0, "marketplace/suppliers/9/first.jpg"),
    ];
    installDatabase(state);

    const images = await getListingImagesByListingIds([10, 11]);

    expect(images.get(10)).toEqual([
      "/marketplace-images/marketplace/suppliers/9/first.jpg",
      "/marketplace-images/marketplace/suppliers/9/second.jpg",
    ]);
    expect(images.get(11)).toEqual([
      "/marketplace-images/marketplace/suppliers/8/only.webp",
    ]);
  });

  it("includes galleries in public and supplier listings and preserves legacy cover URLs", async () => {
    const state = makeState();
    state.listings = [
      listing(10, 9, "https://legacy.example/cover.jpg"),
      listing(11, 9),
    ];
    state.images = [
      image(1, 10, 0, "marketplace/suppliers/9/cover.webp"),
      image(2, 10, 1, "marketplace/suppliers/9/extra.jpg"),
    ];
    installDatabase(state);

    const publicRows = await publicListings();
    const supplierRows = await supplierListings(9);

    expect(publicRows[0]).toMatchObject({
      id: 10,
      imageUrl: "https://legacy.example/cover.jpg",
      images: [
        "https://legacy.example/cover.jpg",
        "/marketplace-images/marketplace/suppliers/9/cover.webp",
        "/marketplace-images/marketplace/suppliers/9/extra.jpg",
      ],
    });
    expect(publicRows[1]).toMatchObject({
      id: 11,
      imageUrl: null,
      images: [],
    });
    expect(supplierRows[0]).toMatchObject({
      id: 10,
      imageUrl: "https://legacy.example/cover.jpg",
      images: [
        "https://legacy.example/cover.jpg",
        "/marketplace-images/marketplace/suppliers/9/cover.webp",
        "/marketplace-images/marketplace/suppliers/9/extra.jpg",
      ],
    });
    expect(supplierRows[1]).toMatchObject({
      id: 11,
      imageUrl: null,
      images: [],
    });
  });

  it("falls back to the legacy cover when no gallery image exists", async () => {
    const state = makeState();
    state.listings = [listing(10, 9, "https://legacy.example/cover.jpg")];
    installDatabase(state);

    await expect(supplierListings(9)).resolves.toMatchObject([
      {
        imageUrl: "https://legacy.example/cover.jpg",
        images: ["https://legacy.example/cover.jpg"],
      },
    ]);
  });

  it("preserves a legacy-only cover after adding gallery photos", async () => {
    const state = makeState();
    const legacyCover = "https://legacy.example/cover.jpg";
    state.listings = [listing(10, 9, legacyCover)];
    installDatabase(state);

    await associateListingImage(10, 9, "marketplace/suppliers/9/first.jpg");

    await expect(supplierListings(9)).resolves.toMatchObject([
      {
        imageUrl: legacyCover,
        images: [
          legacyCover,
          "/marketplace-images/marketplace/suppliers/9/first.jpg",
        ],
      },
    ]);
    await expect(publicListings()).resolves.toMatchObject([
      {
        imageUrl: legacyCover,
        images: [
          legacyCover,
          "/marketplace-images/marketplace/suppliers/9/first.jpg",
        ],
      },
    ]);
  });

  it("does not duplicate a legacy cover already in the gallery", async () => {
    const state = makeState();
    const legacyCover = "/marketplace-images/marketplace/suppliers/9/second.jpg";
    state.listings = [listing(10, 9, legacyCover)];
    state.images = [
      image(1, 10, 0, "marketplace/suppliers/9/first.jpg"),
      image(2, 10, 1, "marketplace/suppliers/9/second.jpg"),
    ];
    installDatabase(state);

    await expect(
      associateListingImage(10, 9, "marketplace/suppliers/9/third.jpg"),
    ).resolves.toMatchObject({
      images: [
        "/marketplace-images/marketplace/suppliers/9/first.jpg",
        legacyCover,
        "/marketplace-images/marketplace/suppliers/9/third.jpg",
      ],
      imageUrl: "/marketplace-images/marketplace/suppliers/9/first.jpg",
    });
  });

  it("caps legacy galleries at five photos", async () => {
    const state = makeState();
    const legacyCover = "https://legacy.example/cover.jpg";
    state.listings = [listing(10, 9, legacyCover)];
    state.images = Array.from({ length: 5 }, (_, displayOrder) =>
      image(
        displayOrder + 1,
        10,
        displayOrder,
        `marketplace/suppliers/9/${displayOrder}.jpg`,
      ),
    );
    installDatabase(state);

    await expect(supplierListings(9)).resolves.toMatchObject([
      {
        imageUrl: legacyCover,
        images: [
          legacyCover,
          "/marketplace-images/marketplace/suppliers/9/0.jpg",
          "/marketplace-images/marketplace/suppliers/9/1.jpg",
          "/marketplace-images/marketplace/suppliers/9/2.jpg",
          "/marketplace-images/marketplace/suppliers/9/3.jpg",
        ],
      },
    ]);
  });
});
