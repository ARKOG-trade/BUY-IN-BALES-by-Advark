import { FormEvent, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  BadgeCheck,
  Boxes,
  ChartNoAxesCombined,
  CircleDollarSign,
  PackagePlus,
  RefreshCw,
  Store,
  Truck,
  Archive,
  Pencil,
  ImagePlus,
  Info,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";

function moneyToKobo(amount: string) {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount);
  if (!match) {
    throw new Error(`Invalid monetary amount: ${amount}`);
  }

  const kobo = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(kobo)) {
    throw new Error(`Monetary amount exceeds the safe integer range: ${amount}`);
  }
  return kobo;
}

function money(amount: number) {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency: "NGN",
    maximumFractionDigits: 0,
  }).format(amount || 0);
}
function fileToDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error(`Could not read ${file.name} as an image.`));
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}
function dealLabel(type: string) {
  if (type === "fixed_return") return "Fixed return";
  if (type === "profit_split") return "Legacy profit split";
  return "Own-business bale";
}
function Metric({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
}) {
  return (
    <div className="metric-card">
      <span className="metric-icon">{icon}</span>
      <span className="metric-label">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function SupplierListingGallery({
  images,
  imageUrl,
  title,
}: {
  images?: string[] | null;
  imageUrl?: string | null;
  title: string;
}) {
  const gallery =
    Array.isArray(images) && images.length > 0
      ? images
      : imageUrl
        ? [imageUrl]
        : [];

  if (!gallery.length) return null;

  return (
    <div className="supplier-listing-gallery">
      <img className="supplier-listing-photo" src={gallery[0]} alt={title} />
      {gallery.length > 1 && (
        <div className="supplier-listing-thumbnails">
          {gallery.slice(1).map((image, index) => (
            <img
              className="supplier-listing-thumbnail"
              key={`${image}-${index}`}
              src={image}
              alt={`${title} photo ${index + 2}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default function Dashboard() {
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const account = trpc.account.me.useQuery();
  const role = account.data?.role;
  const supplierApproved =
    role === "supplier" && account.data?.approvalStatus === "approved";
  const retailer = trpc.retailer.snapshot.useQuery(undefined, {
    enabled: role === "retailer",
  });
  const funded = trpc.retailer.fundedOrders.useQuery(undefined, {
    enabled: role === "retailer",
  });
  const wholesaler = trpc.wholesaler.retailerPerformance.useQuery(undefined, {
    enabled: role === "wholesaler",
  });
  const supplierListings = trpc.supplier.myListings.useQuery(undefined, {
    enabled: supplierApproved,
  });
  const supplierOrders = trpc.supplier.myOrders.useQuery(undefined, {
    enabled: supplierApproved,
  });
  const [selectedDeal, setSelectedDeal] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [expandedSupplierListings, setExpandedSupplierListings] = useState<Record<number, boolean>>({});
  const [expandedSupplierOrders, setExpandedSupplierOrders] = useState<Record<number, boolean>>({});
  const [expandedRetailerOrders, setExpandedRetailerOrders] = useState<Record<string, boolean>>({});
  const [expandedRetailerDeals, setExpandedRetailerDeals] = useState<Record<number, boolean>>({});
  const [fundedOrdersOpen, setFundedOrdersOpen] = useState(false);
  const [baleRecordsOpen, setBaleRecordsOpen] = useState(false);
  const [selectedPhotos, setSelectedPhotos] = useState<File[]>([]);
  const [selectedPhotoPreviews, setSelectedPhotoPreviews] = useState<
    Array<{ file: File; url: string }>
  >([]);
  const [existingGallery, setExistingGallery] = useState<string[]>([]);
  const [legacyImageUrl, setLegacyImageUrl] = useState("");
  const [isSavingListing, setIsSavingListing] = useState(false);
  const isSavingListingRef = useRef(false);
  const addDeal = trpc.retailer.addDeal.useMutation({
    onSuccess: async () => {
      toast.success("Bale record added.");
      await queryClient.invalidateQueries();
    },
    onError: e => toast.error(e.message),
  });
  const addProgress = trpc.retailer.addProgress.useMutation({
    onSuccess: async () => {
      toast.success("Progress update saved.");
      await queryClient.invalidateQueries();
    },
    onError: e => toast.error(e.message),
  });
  const setSharing = trpc.retailer.setPerformanceSharing.useMutation({
    onSuccess: async () => {
      toast.success("Your sharing preference was updated.");
      await queryClient.invalidateQueries();
    },
    onError: e => toast.error(e.message),
  });
  const orderProgress = trpc.retailer.recordOrderProgress.useMutation({
    onSuccess: async () => {
      toast.success("Order progress saved.");
      await queryClient.invalidateQueries();
    },
    onError: e => {
      toast.error(e.message);
    },
  });
  const remittance = trpc.retailer.recordRemittance.useMutation({
    onSuccess: async () => {
      toast.success("Remittance recorded.");
      await queryClient.invalidateQueries();
    },
    onError: e => {
      toast.error(e.message);
    },
  });
  const acceptAllocation = (trpc as any).retailer.acceptCustomerFundedAllocation.useMutation({
    onSuccess: async () => {
      toast.success("Customer-funded order accepted.");
      await queryClient.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const completeAllocation = (trpc as any).retailer.completeCustomerFundedAllocation.useMutation({
    onSuccess: async () => {
      toast.success("Order marked as completed.");
      await queryClient.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const customerRepayment = (trpc as any).retailer.submitCustomerRetailerRepayment.useMutation({
    onSuccess: async () => {
      toast.success("Repayment submitted for Super Admin verification.");
      await queryClient.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const customerOrderProgress = (trpc as any).retailer.recordCustomerFundedOrderProgress.useMutation({
    onSuccess: async () => {
      toast.success("Order progress saved.");
      await queryClient.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const createListing = trpc.supplier.createListing.useMutation();
  const updateListing = trpc.supplier.updateListing.useMutation();
  const archiveListing = trpc.supplier.archiveListing.useMutation({
    onSuccess: async () => {
      toast.success("Listing archived.");
      await queryClient.invalidateQueries();
    },
    onError: e => {
      toast.error(e.message);
    },
  });
  const unarchiveListing = trpc.supplier.unarchiveListing.useMutation({
    onSuccess: async () => {
      toast.success("Listing restored to published stock.");
      await queryClient.invalidateQueries();
    },
    onError: e => {
      toast.error(e.message);
    },
  });
  const uploadPhoto = trpc.supplier.uploadListingPhoto.useMutation();

  useEffect(() => {
    const previews = selectedPhotos.map(file => ({
      file,
      url: URL.createObjectURL(file),
    }));
    setSelectedPhotoPreviews(previews);
    return () => previews.forEach(preview => URL.revokeObjectURL(preview.url));
  }, [selectedPhotos]);
  useEffect(() => {
    if (!account.isLoading && !account.data) setLocation("/login");
  }, [account.isLoading, account.data, setLocation]);
  useEffect(() => {
    const first = retailer.data?.deals?.[0];
    if (first && !selectedDeal) setSelectedDeal(String(first.id));
  }, [retailer.data?.deals, selectedDeal]);
  if (account.isLoading || !account.data)
    return (
      <SiteShell>
        <div className="page-loading">
          <RefreshCw className="spin" /> Loading your business view…
        </div>
      </SiteShell>
    );

  if (role === "supplier" && !supplierApproved) {
    const message =
      account.data.approvalStatus === "rejected"
        ? "Your supplier application was not approved. Please contact support if you need assistance."
        : "Your supplier account is awaiting Super Admin approval. You will be able to manage listings and orders once your account is approved.";

    return (
      <SiteShell>
        <section className="dashboard-page">
          <div className="dashboard-panel">
            <p>{message}</p>
          </div>
        </section>
      </SiteShell>
    );
  }

  if (role === "supplier") {
    const listings = supplierListings.data ?? [];
    async function refreshListingQueries() {
      try {
        await queryClient.invalidateQueries();
      } catch {
        toast.error("Listing saved, but listings could not be refreshed.");
      }
    }
    async function saveListing(event: FormEvent<HTMLFormElement>) {
      event.preventDefault();
      if (isSavingListingRef.current) return;
      const form = event.currentTarget;
      const d = new FormData(form);
      const fields = {
        title: String(d.get("title")).trim(),
        category: String(d.get("category")).trim(),
        grade: String(d.get("grade")).trim(),
        description: String(d.get("description")).trim(),
        imageUrl: legacyImageUrl.trim() || undefined,
        quantityAvailable: Number(d.get("quantityAvailable")),
        price: String(d.get("price")),
        baleOrigin: String(d.get("baleOrigin")).trim(),
        weightKg: String(d.get("weightKg")).trim(),
        location: String(d.get("location")).trim(),
      };
      if (
        !fields.title ||
        !fields.category ||
        !fields.grade ||
        !fields.baleOrigin ||
        !fields.weightKg ||
        !fields.location ||
        fields.quantityAvailable < 0 ||
        Number(fields.price) <= 0 ||
        Number(fields.weightKg) <= 0 ||
        !Number.isFinite(Number(fields.weightKg))
      ) {
        toast.error(
          "Complete all required fields with valid origin, weight, price and stock."
        );
        return;
      }
      const currentLegacyImage = legacyImageUrl.trim();
      const legacyPhotoCount =
        currentLegacyImage && !existingGallery.includes(currentLegacyImage)
          ? 1
          : 0;
      if (
        existingGallery.length + legacyPhotoCount + selectedPhotos.length >
        5
      ) {
        toast.error("A listing can have no more than five photos.");
        return;
      }
      const wasEditing = editingId !== null;
      const selectedPhotoCount = selectedPhotos.length;
      const uploadedPhotos: File[] = [];
      let listingSaved = false;
      let listingId = editingId;
      isSavingListingRef.current = true;
      setIsSavingListing(true);
      try {
        if (listingId !== null) {
          await updateListing.mutateAsync({ id: listingId, ...fields });
          listingSaved = true;
        } else {
          const createdListing = await createListing.mutateAsync(fields);
          listingSaved = true;
          const returnedId = createdListing?.id;
          if (
            typeof returnedId !== "number" ||
            !Number.isSafeInteger(returnedId) ||
            returnedId <= 0
          ) {
            throw new Error(
              "The listing was created, but its ID was not returned. Photos were not uploaded."
            );
          }
          listingId = returnedId;
          setEditingId(returnedId);
        }

        if (listingId === null) {
          throw new Error(
            "The listing ID is unavailable. Photos were not uploaded."
          );
        }
        for (const file of selectedPhotos) {
          const imageDataUrl = await fileToDataUrl(file);
          const result = await uploadPhoto.mutateAsync({
            listingId,
            imageDataUrl,
          });
          uploadedPhotos.push(file);
          setExistingGallery(current => {
            const merged = new Set(current);
            for (const imageUrl of result.images) merged.add(imageUrl);
            return [...merged];
          });
        }
      } catch (error) {
        if (uploadedPhotos.length) {
          setSelectedPhotos(current =>
            current.filter(file => !uploadedPhotos.includes(file))
          );
        }
        if (listingSaved) {
          if (!wasEditing && listingId !== null) setEditingId(listingId);
          await refreshListingQueries();
          const message =
            error instanceof Error
              ? error.message
              : "An unexpected error occurred.";
          if (selectedPhotoCount > 0) {
            toast.error(
              uploadedPhotos.length
                ? `Listing saved, but only ${uploadedPhotos.length} of ${selectedPhotoCount} photos uploaded. ${message}`
                : `Listing saved, but none of the ${selectedPhotoCount} selected photos uploaded. ${message}`
            );
          } else {
            toast.error(`Listing saved, but could not finish: ${message}`);
          }
        } else {
          toast.error(
            error instanceof Error ? error.message : "Could not save listing."
          );
        }
        isSavingListingRef.current = false;
        setIsSavingListing(false);
        return;
      }

      await refreshListingQueries();
      toast.success(wasEditing ? "Listing updated." : "Listing published.");
      form.reset();
      setEditingId(null);
      setExistingGallery([]);
      setSelectedPhotos([]);
      setLegacyImageUrl("");
      isSavingListingRef.current = false;
      setIsSavingListing(false);
    }
    function selectPhotos(event: React.ChangeEvent<HTMLInputElement>) {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = "";
      if (!files.length) return;
      const currentLegacyImage = legacyImageUrl.trim();
      const legacyPhotoCount =
        currentLegacyImage && !existingGallery.includes(currentLegacyImage)
          ? 1
          : 0;
      const availableSlots = Math.max(
        0,
        5 - existingGallery.length - legacyPhotoCount - selectedPhotos.length
      );
      let unsupportedCount = 0;
      let oversizedCount = 0;
      let limitCount = 0;
      const acceptedFiles: File[] = [];
      for (const file of files) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
          unsupportedCount += 1;
        } else if (file.size > 4 * 1024 * 1024) {
          oversizedCount += 1;
        } else if (acceptedFiles.length >= availableSlots) {
          limitCount += 1;
        } else {
          acceptedFiles.push(file);
        }
      }
      if (acceptedFiles.length) {
        setSelectedPhotos(current => [...current, ...acceptedFiles]);
      }
      const errors = [
        unsupportedCount ? `${unsupportedCount} unsupported file(s)` : "",
        oversizedCount ? `${oversizedCount} file(s) exceed 4 MiB` : "",
        limitCount ? `only ${availableSlots} additional photo(s) allowed` : "",
      ].filter(Boolean);
      if (errors.length) {
        toast.error(`Some photos were not added: ${errors.join("; ")}.`);
      }
    }
    const currentLegacyImage = legacyImageUrl.trim();
    const existingPhotoCount =
      existingGallery.length +
      (currentLegacyImage && !existingGallery.includes(currentLegacyImage)
        ? 1
        : 0);
    const totalPhotoCount = existingPhotoCount + selectedPhotos.length;
    return (
      <SiteShell>
        <section className="dashboard-page supplier-dashboard">
          <div className="dashboard-heading">
            <div>
              <p className="eyebrow">Supplier workspace</p>
              <h1>
                Bring your stock
                <br />
                <em>to market.</em>
              </h1>
              <p>
                Publish bales at your own NGN prices and manage stock and
                relevant orders.
              </p>
            </div>
            <div className="dashboard-role-badge">
              <Truck size={17} /> Supplier · {account.data.businessName}
            </div>
          </div>
          <div className="supplier-work-grid">
            <div className="dashboard-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Your listings</p>
                  <h2>Published stock</h2>
                </div>
                <span className="count-pill">{listings.length} listings</span>
              </div>
              {supplierListings.isLoading ? (
                <div className="panel-empty">
                  <RefreshCw className="spin" /> Loading listings…
                </div>
              ) : listings.length ? (
                <div className="supplier-listings">
                  {listings.map((item: any) => (
                    <article className="supplier-listing" key={item.id}>
  <SupplierListingGallery
    images={item.images}
    imageUrl={item.imageUrl}
    title={item.title}
  />
  <div className="supplier-listing-content">
    <div className="supplier-listing-title-row">
      <div>
        <span className="deal-row-tag">
          {item.category} · {item.grade}
        </span>
        <h3>{item.title}</h3>
      </div>
      <button
        type="button"
        className="supplier-info-toggle"
        aria-label={expandedSupplierListings[item.id] ? "Hide listing details" : "Show listing details"}
        aria-expanded={!!expandedSupplierListings[item.id]}
        onClick={() =>
          setExpandedSupplierListings(current => ({
            ...current,
            [item.id]: !current[item.id],
          }))
        }
      >
        <Info size={17} />
      </button>
    </div>
    <div className={`supplier-listing-details ${expandedSupplierListings[item.id] ? "is-expanded" : ""}`}>
      <p>{item.description}</p>
      <p className="deal-row-meta">
        {money(Number(item.price))} / bale ·{" "}
        {item.quantityAvailable} available · {item.location}
      </p>
      {(item.baleOrigin || item.weightKg) && (
        <p className="deal-row-meta">
          {item.baleOrigin ? `Origin: ${item.baleOrigin}` : ""}
          {item.baleOrigin && item.weightKg ? " · " : ""}
          {item.weightKg ? `${item.weightKg} kg per bale` : ""}
        </p>
      )}
      <span className="deal-status">
        {item.status ?? "Published"}
      </span>
      <div className="supplier-listing-actions">
        <button
          type="button"
          className="button button-light"
          onClick={() => {
            setEditingId(item.id);
            const gallery = Array.isArray(item.images)
              ? item.images
              : [];
            setExistingGallery(
              gallery.length
                ? gallery
                : item.imageUrl
                  ? [item.imageUrl]
                  : []
            );
            setSelectedPhotos([]);
            setLegacyImageUrl(item.imageUrl ?? "");
            const form =
              document.querySelector<HTMLFormElement>(
                ".listing-form"
              );
            if (!form) return;
            for (const [key, value] of Object.entries(item)) {
              const field = form.elements.namedItem(key) as
                | HTMLInputElement
                | HTMLTextAreaElement
                | HTMLSelectElement
                | null;
              if (field && value != null)
                field.value = String(value);
            }
            form.scrollIntoView({ behavior: "smooth", block: "start" });
            form.querySelector<HTMLInputElement>('[name="title"]')?.focus();
          }}
          disabled={isSavingListing}
        >
          <Pencil size={15} /> Edit
        </button>
        {item.status === "archived" ? (
          <button
            type="button"
            className="button button-light"
            onClick={() => unarchiveListing.mutate({ id: item.id })}
            disabled={unarchiveListing.isPending || isSavingListing}
          >
            <Archive size={15} /> Unarchive
          </button>
        ) : (
          <button
            type="button"
            className="button button-light"
            onClick={() => archiveListing.mutate({ id: item.id })}
            disabled={archiveListing.isPending || isSavingListing}
          >
            <Archive size={15} /> Archive
          </button>
        )}
      </div>
    </div>
  </div>
</article>
                  ))}
                </div>
              ) : (
                <div className="panel-empty">
                  <Boxes size={26} />
                  <h3>No listings yet</h3>
                  <p>
                    Create a listing to publish available bales at your price.
                  </p>
                </div>
              )}
            </div>
            <div className="dashboard-side-panels">
              <div className="dashboard-panel compact-panel">
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">
                      {editingId ? "Edit listing" : "New listing"}
                    </p>
                    <h2>{editingId ? "Update stock" : "Publish a bale"}</h2>
                  </div>
                  <PackagePlus size={20} />
                </div>
                <form
                  className="form-stack compact-form listing-form"
                  onSubmit={saveListing}
                >
                  <label>
                    Title
                    <input
                      name="title"
                      required
                      minLength={2}
                      maxLength={120}
                    />
                  </label>
<div className="form-row">
  <label>
    Category
    <select name="category" required defaultValue="">
      <option value="" disabled>
        Select category
      </option>
      <option value="Men's clothing">Men's clothing</option>
      <option value="Women's clothing">Women's clothing</option>
      <option value="Children's clothing">Children's clothing</option>
    </select>
  </label>
  <label>
    Grade
    <select name="grade" required defaultValue="">
      <option value="" disabled>
        Select grade
      </option>
      <option value="A Grade">A Grade</option>
      <option value="B Grade">B Grade</option>
      <option value="C Grade">C Grade</option>
      <option value="Clearance">Clearance</option>
    </select>
  </label>
</div>
                  <label>
                    Description
                    <textarea
                      name="description"
                      rows={3}
                      required
                      maxLength={1000}
                    />
                  </label>
                  <div className="form-row">
                    <label>
                      Bale origin country
                      <input name="baleOrigin" required maxLength={120} />
                    </label>
                    <label>
                      Kilograms (kg)
                      <input
                        name="weightKg"
                        type="number"
                        min="0.01"
                        max="5000"
                        step="0.01"
                        required
                      />
                    </label>
                  </div>
                  <label>
                    Cover image URL{" "}
                    <span className="optional-label">optional</span>
                    <input
                      name="imageUrl"
                      placeholder="Legacy image URL"
                      value={legacyImageUrl}
                      onChange={event => setLegacyImageUrl(event.target.value)}
                    />
                  </label>
                  <div className="listing-photo-upload">
                    <div className="listing-photo-upload-heading">
                      <span>
                        Listing photos ({totalPhotoCount}/5)
                      </span>
                      <span className="photo-upload-control">
                        <ImagePlus size={16} />
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          multiple
                          aria-label="Select listing photos"
                          onChange={selectPhotos}
                          disabled={isSavingListing || totalPhotoCount >= 5}
                        />
                      </span>
                    </div>
                    <span className="optional-label">
                      JPEG, PNG or WebP · up to 4 MiB each · five photos maximum
                    </span>
                    {(existingGallery.length > 0 ||
                      selectedPhotoPreviews.length > 0) && (
                      <div className="listing-photo-previews">
                        {existingGallery.map((url, index) => (
                          <figure
                            className="listing-photo-preview"
                            key={`existing-${index}-${url}`}
                          >
                            <img src={url} alt={`Existing listing photo ${index + 1}`} />
                            <figcaption>Existing photo {index + 1}</figcaption>
                          </figure>
                        ))}
                        {selectedPhotoPreviews.map(({ file, url }, index) => (
                          <figure
                            className="listing-photo-preview"
                            key={`${file.name}-${file.lastModified}-${index}`}
                          >
                            <img src={url} alt={`Selected ${file.name}`} />
                            <figcaption>
                              <span>{file.name}</span>
                              <button
                                type="button"
                                className="button button-light"
                                onClick={() =>
                                  setSelectedPhotos(current =>
                                    current.filter((_, fileIndex) => fileIndex !== index)
                                  )
                                }
                                disabled={isSavingListing}
                              >
                                Remove
                              </button>
                            </figcaption>
                          </figure>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="form-row">
                    <label>
                      Quantity available
                      <input
                        name="quantityAvailable"
                        type="number"
                        min="0"
                        step="1"
                        required
                      />
                    </label>
                    <label>
                      Price (NGN)
                      <input
                        name="price"
                        type="number"
                        min="1"
                        step="1"
                        required
                      />
                    </label>
                  </div>
                  <label>
                    Location
                    <input name="location" required maxLength={160} />
                  </label>
                  <button
                    className="button button-dark button-wide"
                    type="submit"
                    disabled={isSavingListing}
                  >
                    {isSavingListing
                      ? "Saving listing…"
                      : editingId
                        ? "Save listing"
                        : "Publish listing"}
                    <ArrowRight size={16} />
                  </button>
                  {editingId && (
                    <button
                      className="button button-light button-wide"
                      type="button"
                      onClick={() => {
                        setEditingId(null);
                        setExistingGallery([]);
                        setSelectedPhotos([]);
                        setLegacyImageUrl("");
                        document
                          .querySelector<HTMLFormElement>(".listing-form")
                          ?.reset();
                      }}
                      disabled={isSavingListing}
                    >
                      Cancel edit
                    </button>
                  )}
                </form>
              </div>
              <div className="dashboard-panel compact-panel">
                <div className="panel-heading">
                  <div>
                    <p className="eyebrow">Order desk</p>
                    <h2>Relevant orders</h2>
                  </div>
                  <Boxes size={20} />
                </div>
                {supplierOrders.isLoading ? (
                  <div className="panel-empty">
                    <RefreshCw className="spin" /> Loading orders…
                  </div>
                ) : supplierOrders.data?.length ? (
                  <div className="supplier-order-list">
                    {supplierOrders.data.map((order: any) => (
                      <article className="supplier-order-row" key={order.id}>
  <div className="supplier-order-summary">
    <div>
      <strong>Order {order.id}</strong>
      <span>{order.status ?? "Request"}</span>
    </div>
    <button
      type="button"
      className="supplier-info-toggle"
      aria-label={expandedSupplierOrders[order.id] ? "Hide order details" : "Show order details"}
      aria-expanded={!!expandedSupplierOrders[order.id]}
      onClick={() =>
        setExpandedSupplierOrders(current => ({
          ...current,
          [order.id]: !current[order.id],
        }))
      }
    >
      <Info size={17} />
    </button>
  </div>
  <div className={`supplier-order-details ${expandedSupplierOrders[order.id] ? "is-expanded" : ""}`}>
    {order.lines?.length ? (
      order.lines.map((line: any, index: number) => (
        <p key={`${line.title}-${index}`}>
          {line.title} · {line.quantity} bale(s)
          {line.baleOrigin ? ` · Origin: ${line.baleOrigin}` : ""}
          {line.weightKg ? ` · ${line.weightKg} kg per bale` : ""}
        </p>
      ))
    ) : (
      <p>Bale order</p>
    )}
    <small>{order.paymentStatus ?? "Payment pending"}</small>
  </div>
</article>
                    ))}
                  </div>
                ) : (
                  <div className="inline-empty">
                    <p>No relevant orders yet.</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>
      </SiteShell>
    );
  }

  if (role === "wholesaler") {
    const rows = wholesaler.data ?? [];
    const totalRetailers = rows.length;
    const activeBales = rows.reduce((t, r) => t + r.activeDeals, 0);
    const sales = rows.reduce((t, r) => t + r.itemsSold, 0);
    const totalProfit = rows.reduce((t, r) => t + r.reportedProfit, 0);
    return (
      <SiteShell>
        <section className="dashboard-page">
          <div className="dashboard-heading">
            <div>
              <p className="eyebrow">Wholesaler workspace</p>
              <h1>
                See the work
                <br />
                <em>moving forward.</em>
              </h1>
              <p>
                Performance shown here is retailer-reported. Retailers control
                whether their business name and results are shared.
              </p>
            </div>
            <div className="dashboard-role-badge">
              <Truck size={17} /> Wholesaler · {account.data.businessName}
            </div>
          </div>
          <div className="metrics-row">
            <Metric
              label="Shared retailers"
              value={String(totalRetailers)}
              icon={<Store size={19} />}
            />
            <Metric
              label="Active bales"
              value={String(activeBales)}
              icon={<Boxes size={19} />}
            />
            <Metric
              label="Items reported sold"
              value={sales.toLocaleString()}
              icon={<ChartNoAxesCombined size={19} />}
            />
            <Metric
              label="Reported profit · NGN"
              value={money(totalProfit)}
              icon={<CircleDollarSign size={19} />}
            />
          </div>
          <div className="dashboard-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Shared retailer performance</p>
                <h2>Who's building momentum?</h2>
              </div>
              <span className="live-pill">
                <i /> Opt-in reports
              </span>
            </div>
            {wholesaler.isLoading ? (
              <div className="panel-empty">
                <RefreshCw className="spin" /> Loading shared reports…
              </div>
            ) : rows.length ? (
              <div className="performance-table-wrap">
                <table className="performance-table">
                  <thead>
                    <tr>
                      <th>Retailer</th>
                      <th>Location</th>
                      <th>Active bales</th>
                      <th>Items sold</th>
                      <th>Reported sales</th>
                      <th>Reported profit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr key={row.id}>
                        <td>
                          <span className="rank-chip">
                            {String(index + 1).padStart(2, "0")}
                          </span>
                          <span className="retailer-name-cell">
                            <strong>{row.businessName}</strong>
                            <small>{row.fullName}</small>
                          </span>
                        </td>
                        <td>{row.location}</td>
                        <td>{row.activeDeals}</td>
                        <td>{row.itemsSold.toLocaleString()}</td>
                        <td>{money(row.revenue)}</td>
                        <td
                          className={
                            row.reportedProfit >= 0
                              ? "profit-positive"
                              : "profit-negative"
                          }
                        >
                          {money(row.reportedProfit)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="panel-empty">
                <Store size={26} />
                <h3>No shared retailer reports yet</h3>
                <p>
                  Opt-in retailer results will appear here. Private contact and
                  sign-in details remain hidden.
                </p>
              </div>
            )}
            <p className="table-note">
              Performance ranks by retailer-reported profit. Figures are in NGN
              and are not independently verified.
            </p>
          </div>
          <div className="dashboard-footnote">
            <BadgeCheck size={17} /> Retailers choose whether to share
            performance.
          </div>
        </section>
      </SiteShell>
    );
  }

  const deals = retailer.data?.deals ?? [];
  const reports = retailer.data?.reports ?? [];
  const totalRevenue = reports.reduce((s, r) => s + r.revenue, 0);
  const totalExpenses = reports.reduce((s, r) => s + r.expenses, 0);
  const totalItems = reports.reduce((s, r) => s + r.itemsSold, 0);
  const totalProfit = totalRevenue - totalExpenses;
  function createDeal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = event.currentTarget;
    const d = new FormData(f);
    const dealType = String(d.get("dealType")) as
      | "own_business"
      | "fixed_return";
    const capital = Number(d.get("capital"));
    if (!Number.isFinite(capital) || capital <= 0) {
      toast.error("Enter a capital amount above zero.");
      return;
    }
    addDeal.mutate({
      label: String(d.get("label")).trim(),
      buyerName: String(d.get("buyerName") ?? "") || undefined,
      dealType,
      capital,
      fixedProfitPercent: dealType === "fixed_return" ? 50 : undefined,
      currency: "NGN",
    });
    f.reset();
  }
  function createReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = event.currentTarget;
    const d = new FormData(f);
    addProgress.mutate({
      dealId: Number(d.get("dealId")),
      itemsSold: Number(d.get("itemsSold")),
      revenue: Number(d.get("revenue")),
      expenses: Number(d.get("expenses")),
      note: String(d.get("note") ?? "") || undefined,
    });
    f.reset();
  }
  function progressFor(order: any, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const d = new FormData(event.currentTarget);
    const itemsSold = Number(d.get("itemsSold")),
      revenue = Number(d.get("revenue")),
      expenses = Number(d.get("expenses"));
    if (
      [itemsSold, revenue, expenses].some(n => !Number.isFinite(n) || n < 0)
    ) {
      toast.error("Progress amounts must be zero or more.");
      return;
    }
    orderProgress.mutate({
      orderId: order.id,
      itemsSold,
      revenue,
      expenses,
      note: String(d.get("note") || "") || undefined,
    });
    (event.currentTarget as HTMLFormElement).reset();
  }
  function sendRemittance(order: any, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = event.currentTarget;
    const d = new FormData(f);
    const amount = Number(d.get("amount"));
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error("Enter a remittance amount above zero.");
      return;
    }
    remittance.mutate({
      orderId: order.id,
      amount,
      note: String(d.get("note") || "") || undefined,
    });
    f.reset();
  }
  function progressCustomerOrder(order: any, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const d = new FormData(form);
    const itemsSold = Number(d.get("itemsSold"));
    const revenue = Number(d.get("revenue"));
    const expenses = Number(d.get("expenses"));

    if ([itemsSold, revenue, expenses].some(n => !Number.isFinite(n) || n < 0)) {
      toast.error("Progress amounts must be zero or more.");
      return;
    }

    customerOrderProgress.mutate({
      orderId: order.id,
      itemsSold,
      revenue,
      expenses,
      note: String(d.get("note") || "").trim() || undefined,
    });
    form.reset();
  }

  function submitCustomerRepayment(order: any, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const d = new FormData(form);
    const amount = Number(d.get("amount"));
    const paymentReference = String(d.get("paymentReference") || "").trim();
    const evidenceUrl = String(d.get("evidenceUrl") || "").trim();

    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error("Enter a repayment amount above zero.");
      return;
    }
    if (!paymentReference && !evidenceUrl) {
      toast.error("Provide a payment reference or payment evidence.");
      return;
    }
    if (evidenceUrl) {
      try {
        new URL(evidenceUrl);
      } catch {
        toast.error("Enter a valid evidence URL.");
        return;
      }
    }

    customerRepayment.mutate({
      partnershipId: order.partnership.id,
      amount,
      paymentReference: paymentReference || undefined,
      evidenceUrl: evidenceUrl || undefined,
    });
    form.reset();
  }
  return (
    <SiteShell>
      <section className="dashboard-page retailer-dashboard">
        <div className="dashboard-heading">
          <div>
            <p className="eyebrow">Retailer workspace</p>
            <h1>
              Keep your
              <br />
              <em>progress in view.</em>
            </h1>
            <p>
              Manage eligible funded orders and your existing bale records.
              Updates and remittances are recorded against assigned orders.
            </p>
          </div>
          <div className="dashboard-role-badge">
            <Store size={17} /> Retailer · {account.data.businessName}
          </div>
        </div>
        <div className="metrics-row">
          <Metric
            label="Bales on your books"
            value={String(deals.length)}
            icon={<Boxes size={19} />}
          />
          <Metric
            label="Items sold"
            value={totalItems.toLocaleString()}
            icon={<ChartNoAxesCombined size={19} />}
          />
          <Metric
            label="Reported sales · NGN"
            value={money(totalRevenue)}
            icon={<CircleDollarSign size={19} />}
          />
          <Metric
            label="Reported profit · NGN"
            value={money(totalProfit)}
            icon={<BadgeCheck size={19} />}
          />
        </div>
        <label className="sharing-control">
          <input
            type="checkbox"
            checked={account.data.performanceSharing === "shared"}
            disabled={setSharing.isPending}
            onChange={e => setSharing.mutate({ shared: e.target.checked })}
          />
          <span>
            <strong>Share my progress with wholesalers</strong>
            <small>
              {account.data.performanceSharing === "shared"
                ? "Your business name, location and reported results are visible to signed-in wholesalers."
                : "Your retailer performance stays private. Turn this on to appear in wholesaler comparisons."}
            </small>
          </span>
        </label>
        <div className="dashboard-panel funded-orders-panel">
          <button
            type="button"
            className="retailer-section-toggle"
            aria-expanded={fundedOrdersOpen}
            onClick={() => setFundedOrdersOpen(open => !open)}
          >
            <span>Funded orders</span>
            <span className="count-pill">{funded.data?.length ?? 0} assigned</span>
            <span aria-hidden="true">⌄</span>
          </button>
          <div className={`retailer-section-content ${fundedOrdersOpen ? "is-open" : ""}`}>
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Funded orders</p>
              <h2>Investment and payout tracking</h2>
            </div>
            <span className="count-pill">
              {funded.data?.length ?? 0} assigned
            </span>
          </div>
          <p className="payout-disclosure">
            Funded orders pay the invested principal plus 50% profit: total
            payout is 150% of investment. Example: {money(100000)} investment to{" "}
            {money(150000)} total payout.
          </p>
          {funded.isLoading ? (
            <div className="panel-empty">
              <RefreshCw className="spin" /> Loading assigned orders…
            </div>
          ) : funded.data?.length ? (
            <div className="funded-order-list">
              {funded.data.map((order: any) => {
                if (order.allocationType === "customer_funded") {
                  const partnership = order.partnership;
                  if (!partnership) return null;

                  const totalPayoutKobo = moneyToKobo(partnership.totalPayoutAmount);
                  const repaidKobo = moneyToKobo(partnership.amountRepaid ?? "0");
                  const remainingKobo = Math.max(0, totalPayoutKobo - repaidKobo);

                  return (
                    <article className="funded-order-card" key={`customer-funded-${order.allocationId}`}>
                      <div className="deal-row-top">
                        <span className="deal-row-tag">Customer-funded allocation</span>
                        <span className="deal-status">
                          <i />
                          {order.allocationStatus}
                        </span>
                      </div>

                      <div className="retailer-card-summary">
                        <h3>{order.orderRef}</h3>
                        <button
                          type="button"
                          className="supplier-info-toggle"
                          aria-label={expandedRetailerOrders[`customer-${order.allocationId}`] ? "Hide order details" : "Show order details"}
                          aria-expanded={!!expandedRetailerOrders[`customer-${order.allocationId}`]}
                          onClick={() => setExpandedRetailerOrders(current => ({
                            ...current,
                            [`customer-${order.allocationId}`]: !current[`customer-${order.allocationId}`],
                          }))}
                        >
                          <Info size={17} />
                        </button>
                      </div>
                      <div className={`retailer-order-details ${expandedRetailerOrders[`customer-${order.allocationId}`] ? "is-expanded" : ""}`}>
                        <div className="funded-order-lines">
                        {(order.lines ?? []).map((line: any, index: number) => (
                          <p key={`${line.title}-${index}`}>
                            {line.title} · {line.quantity} bale(s) · {money(Number(line.lineAmount))}
                          </p>
                        ))}
                      </div>

                      <div className="funded-order-financials">
                        <span>
                          Your principal
                          <strong>{money(Number(partnership.principalAmount))}</strong>
                        </span>
                        <span>
                          50% profit
                          <strong>{money(Number(partnership.profitAmount))}</strong>
                        </span>
                        <span>
                          Total repayment
                          <strong>{money(totalPayoutKobo / 100)}</strong>
                        </span>
                      </div>

                      <p className="deal-row-meta">
                        Repayment due: {new Date(partnership.dueAt).toLocaleDateString()}.
                        Verified repayments: {money(repaidKobo / 100)}.
                        Outstanding: {money(remainingKobo / 100)}.
                      </p>

                      {order.allocationStatus === "pending" && (
                        <button
                          className="button button-orange"
                          type="button"
                          disabled={acceptAllocation.isPending}
                          onClick={() => acceptAllocation.mutate({ allocationId: order.allocationId })}
                        >
                          {acceptAllocation.isPending ? "Accepting..." : "Accept this order"}
                        </button>
                      )}

                      {order.allocationStatus === "accepted" && (
                        <div className="funded-order-forms">
                          <form
                            className="form-stack compact-form"
                            onSubmit={e => progressCustomerOrder(order, e)}
                          >
                            <h4>Sales / progress update</h4>
                            <div className="form-row">
                              <label>
                                Items sold
                                <input name="itemsSold" type="number" min="0" step="1" required />
                              </label>
                              <label>
                                Revenue (NGN)
                                <input name="revenue" type="number" min="0" step="0.01" required />
                              </label>
                            </div>
                            <label>
                              Expenses (NGN)
                              <input name="expenses" type="number" min="0" step="0.01" required />
                            </label>
                            <label>
                              Note <span className="optional-label">optional</span>
                              <textarea name="note" rows={2} maxLength={500} />
                            </label>
                            <button className="button button-orange" type="submit" disabled={customerOrderProgress.isPending}>
                              Save progress
                            </button>
                          </form>

                          <div className="form-stack compact-form">
                            <h4>Complete order handling</h4>
                            <p>Mark this allocation completed when you have finished handling the customer's order.</p>
                            <button
                              className="button button-dark"
                              type="button"
                              disabled={completeAllocation.isPending}
                              onClick={() => {
                                if (window.confirm("Confirm that you have completed this customer order?")) {
                                  completeAllocation.mutate({ allocationId: order.allocationId });
                                }
                              }}
                            >
                              {completeAllocation.isPending ? "Updating..." : "Mark order completed"}
                            </button>
                          </div>
                        </div>
                      )}

                      {order.allocationStatus === "completed" && (
                        <p className="deal-row-meta">Order handling completed. Any outstanding repayment remains due separately.</p>
                      )}

                      {(order.progress ?? []).length > 0 && (
                        <div className="funded-order-history">
                          <strong>Progress reports</strong>
                          {order.progress.map((entry: any) => (
                            <small key={entry.id}>
                              {new Date(entry.createdAt).toLocaleDateString()} · {entry.itemsSold} items sold ·
                              {money(Number(entry.revenue))} revenue · {money(Number(entry.expenses))} expenses
                              {entry.note ? ` · ${entry.note}` : ""}
                            </small>
                          ))}
                        </div>
                      )}

                      <div className="funded-order-history">
                        <strong>Repayment submissions</strong>
                        {(order.repayments ?? []).length > 0 ? (
                          order.repayments.map((entry: any) => (
                            <small key={entry.id}>
                              {new Date(entry.createdAt).toLocaleDateString()} · {money(Number(entry.amount))} · {entry.status}
                              {entry.paymentReference ? ` · Ref: ${entry.paymentReference}` : ""}
                              {entry.rejectionReason ? ` · Reason: ${entry.rejectionReason}` : ""}
                              {entry.evidenceUrl ? (
                                <> · <a href={entry.evidenceUrl} target="_blank" rel="noreferrer">View evidence</a></>
                              ) : ""}
                            </small>
                          ))
                        ) : (
                          <small>No repayment submissions yet.</small>
                        )}
                      </div>

                      {remainingKobo > 0 && (
                        <form
                          className="form-stack compact-form"
                          onSubmit={e => submitCustomerRepayment(order, e)}
                        >
                          <h4>Submit repayment for verification</h4>
                          <label>
                            Amount (NGN)
                            <input
                              name="amount"
                              type="number"
                              min="0.01"
                              max={remainingKobo / 100}
                              step="0.01"
                              required
                            />
                          </label>
                          <label>
                            Payment reference <span className="optional-label">optional if evidence is provided</span>
                            <input name="paymentReference" type="text" maxLength={255} />
                          </label>
                          <label>
                            Evidence URL <span className="optional-label">optional if reference is provided</span>
                            <input name="evidenceUrl" type="url" maxLength={2048} placeholder="https://..." />
                          </label>
                          <button
                            className="button button-dark"
                            type="submit"
                            disabled={customerRepayment.isPending}
                          >
                            {customerRepayment.isPending ? "Submitting..." : "Submit repayment"}
                          </button>
                          <small>Submissions count toward repayment only after Super Admin verification. Pending submissions are not yet credited.</small>
                        </form>
                      )}
                      </div>
                    </article>
                  );
                }
                const repaidKobo = (order.remittances ?? [])
                  .filter((r: any) => r.status === "successful")
                  .reduce(
                    (sum: number, r: any) => {
                      const total = sum + moneyToKobo(r.amount);
                      if (!Number.isSafeInteger(total)) {
                        throw new Error(
                          "Successful remittance total exceeds the safe integer range",
                        );
                      }
                      return total;
                    },
                    0,
                  );
                const totalPayoutKobo = moneyToKobo(order.totalPayoutAmount);
                const remainingKobo = Math.max(
                  0,
                  totalPayoutKobo - repaidKobo,
                );
                return (
                  <article className="funded-order-card" key={order.id}>
                    <div className="deal-row-top">
                      <span className="deal-row-tag">
                        Assigned funded order
                      </span>
                      <span className="deal-status">
                        <i />
                        {order.status ?? "Eligible"}
                      </span>
                    </div>
                    <div className="retailer-card-summary">
                      <h3>{order.orderRef}</h3>
                      <button
                        type="button"
                        className="supplier-info-toggle"
                        aria-label={expandedRetailerOrders[`assigned-${order.id}`] ? "Hide order details" : "Show order details"}
                        aria-expanded={!!expandedRetailerOrders[`assigned-${order.id}`]}
                        onClick={() => setExpandedRetailerOrders(current => ({
                          ...current,
                          [`assigned-${order.id}`]: !current[`assigned-${order.id}`],
                        }))}
                      >
                        <Info size={17} />
                      </button>
                    </div>
                    <div className={`retailer-order-details ${expandedRetailerOrders[`assigned-${order.id}`] ? "is-expanded" : ""}`}>
                    <div className="funded-order-lines">
                      {order.lines.map((line: any, index: number) => (
                        <p key={`${line.title}-${index}`}>
                          {line.title} · {line.quantity} bale(s) ·{" "}
                          {money(Number(line.lineAmount))}
                          {line.baleOrigin ? ` · Origin: ${line.baleOrigin}` : ""}
                          {line.weightKg ? ` · ${line.weightKg} kg per bale` : ""}
                        </p>
                      ))}
                    </div>
                    <div className="funded-order-financials">
                      <span>
                        Investment
                        <strong>{money(Number(order.investmentAmount))}</strong>
                      </span>
                      <span>
                        50% profit
                        <strong>{money(Number(order.profitAmount))}</strong>
                      </span>
                      <span>
                        Total payout (150%)
                        <strong>{money(totalPayoutKobo / 100)}</strong>
                      </span>
                    </div>
                    <p className="deal-row-meta">
                      Verified remittances: {money(repaidKobo / 100)} of{" "}
                      {money(totalPayoutKobo / 100)} target · Only successful
                      remittances count toward repayment.
                    </p>
                    {order.progress.length > 0 && (
                      <div className="funded-order-history">
                        <strong>Progress reports</strong>
                        {order.progress.map((entry: any) => (
                          <small key={entry.id}>
                            {new Date(entry.createdAt).toLocaleDateString()} ·{" "}
                            {entry.itemsSold} items sold ·{" "}
                            {money(Number(entry.revenue))} revenue ·{" "}
                            {money(Number(entry.expenses))} expenses
                            {entry.note ? ` · ${entry.note}` : ""}
                          </small>
                        ))}
                      </div>
                    )}
                    {order.remittances.length > 0 && (
                      <div className="funded-order-history">
                        <strong>Remittance records</strong>
                        {order.remittances.map((entry: any) => (
                          <small key={entry.id}>
                            {new Date(entry.createdAt).toLocaleDateString()} ·{" "}
                            {money(Number(entry.amount))} · {entry.status}
                          </small>
                        ))}
                      </div>
                    )}
                    <div className="funded-order-forms">
                      <form
                        className="form-stack compact-form"
                        onSubmit={e => progressFor(order, e)}
                      >
                        <h4>Sales / progress update</h4>
                        <div className="form-row">
                          <label>
                            Items sold
                            <input
                              name="itemsSold"
                              type="number"
                              min="0"
                              step="1"
                              required
                            />
                          </label>
                          <label>
                            Revenue (NGN)
                            <input
                              name="revenue"
                              type="number"
                              min="0"
                              step="1"
                              required
                            />
                          </label>
                        </div>
                        <label>
                          Expenses (NGN)
                          <input
                            name="expenses"
                            type="number"
                            min="0"
                            step="1"
                            required
                          />
                        </label>
                        <label>
                          Note <span className="optional-label">optional</span>
                          <textarea name="note" rows={2} maxLength={500} />
                        </label>
                        <button
                          className="button button-orange"
                          type="submit"
                          disabled={orderProgress.isPending}
                        >
                          Save progress
                        </button>
                      </form>
                      <form
                        className="form-stack compact-form"
                        onSubmit={e => sendRemittance(order, e)}
                      >
                        <h4>Record remittance</h4>
                        <label>
                          Amount (NGN)
                          <input
                            name="amount"
                            type="number"
                            min="1"
                            max={remainingKobo / 100}
                            step="0.01"
                            required
                          />
                        </label>
                        <label>
                          Note <span className="optional-label">optional</span>
                          <textarea name="note" rows={2} maxLength={500} />
                        </label>
                        <button
                          className="button button-dark"
                          type="submit"
                          disabled={remittance.isPending || remainingKobo <= 0}
                        >
                          Record remittance
                        </button>
                        <small>
                          Recording a remittance logs an off-site transfer; this
                          does not make a payment.
                        </small>
                      </form>
                    </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="panel-empty">
              <Boxes size={26} />
              <h3>No assigned funded orders</h3>
              <p>
                Only eligible orders assigned to your retailer account will
                appear here.
              </p>
            </div>
          )}
          </div>
        </div>
        <div className="retailer-work-grid">
          <div className="dashboard-panel deal-log-panel">
            <button
              type="button"
              className="retailer-section-toggle"
              aria-expanded={baleRecordsOpen}
              onClick={() => setBaleRecordsOpen(open => !open)}
            >
              <span>Your bale records</span>
              <span className="count-pill">{deals.length} total</span>
              <span aria-hidden="true">⌄</span>
            </button>
          <div className={`retailer-section-content ${baleRecordsOpen ? "is-open" : ""}`}>
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Your bale records</p>
                <h2>Track existing arrangements</h2>
              </div>
              <span className="count-pill">{deals.length} total</span>
            </div>
            {retailer.isLoading ? (
              <div className="panel-empty">
                <RefreshCw className="spin" /> Loading your records…
              </div>
            ) : deals.length ? (
              <div className="deal-list">
                {[...deals]
                  .sort((a, b) => b.id - a.id)
                  .map(deal => {
                    const rs = reports.filter(r => r.dealId === deal.id);
                    const sold = rs.reduce((s, r) => s + r.itemsSold, 0),
                      revenue = rs.reduce((s, r) => s + r.revenue, 0),
                      expenses = rs.reduce((s, r) => s + r.expenses, 0);
                    return (
                      <article className="deal-row" key={deal.id}>
                        <div className="deal-row-top">
                          <span className="deal-row-tag">
                            {dealLabel(deal.dealType)}
                          </span>
                          <span className="deal-status">
                            <i />
                            {deal.status}
                          </span>
                        </div>
                        <div className="retailer-card-summary">
                          <h3>{deal.label}</h3>
                          <button
                            type="button"
                            className="supplier-info-toggle"
                            aria-label={expandedRetailerDeals[deal.id] ? "Hide bale details" : "Show bale details"}
                            aria-expanded={!!expandedRetailerDeals[deal.id]}
                            onClick={() => setExpandedRetailerDeals(current => ({
                              ...current,
                              [deal.id]: !current[deal.id],
                            }))}
                          >
                            <Info size={17} />
                          </button>
                        </div>
                        <div className={`retailer-deal-details ${expandedRetailerDeals[deal.id] ? "is-expanded" : ""}`}>
                        <p className="deal-row-meta">
                          Capital logged: {money(deal.capital)}
                          {deal.buyerName ? ` · Buyer: ${deal.buyerName}` : ""}
                        </p>
                        {deal.dealType === "fixed_return" && (
                          <p className="deal-fixed-note">
                            Agreed fixed return: {deal.fixedProfitPercent}%
                          </p>
                        )}
                        <div className="deal-stats">
                          <span>{sold} items sold</span>
                          <span>{money(revenue)} sales</span>
                          <span>{money(revenue - expenses)} net reported</span>
                        </div>
                        <div className="deal-reports">
                          {rs.length ? (
                            [...rs]
                              .sort(
                                (a, b) =>
                                  new Date(b.reportDate).getTime() -
                                  new Date(a.reportDate).getTime()
                              )
                              .slice(0, 2)
                              .map(r => (
                                <div className="report-line" key={r.id}>
                                  <span>
                                    {new Date(
                                      r.reportDate
                                    ).toLocaleDateString()}
                                  </span>
                                  <span>
                                    +{r.itemsSold} items · {money(r.revenue)}{" "}
                                    sales
                                  </span>
                                  {r.note && <small>{r.note}</small>}
                                </div>
                              ))
                          ) : (
                            <small>No progress updates on this bale yet.</small>
                          )}
                        </div>
                        </div>
                      </article>
                    );
                  })}
              </div>
            ) : (
              <div className="panel-empty">
                <Boxes size={26} />
                <h3>No legacy bale records</h3>
                <p>Existing arrangements and progress will appear here.</p>
              </div>
            )}
          </div>
          </div>
          <div className="dashboard-side-panels">
            <div className="dashboard-panel compact-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Legacy record</p>
                  <h2>Add a bale</h2>
                </div>
                <PackagePlus size={20} />
              </div>
              <form className="form-stack compact-form" onSubmit={createDeal}>
                <label>
                  Bale / arrangement name
                  <input name="label" required minLength={2} maxLength={120} />
                </label>
                <label>
                  Arrangement
                  <select name="dealType" defaultValue="own_business">
                    <option value="own_business">My own business</option>
                    <option value="fixed_return">
                      Existing fixed-return arrangement
                    </option>
                  </select>
                </label>
                <label>
                  Buyer / partner name{" "}
                  <span className="optional-label">optional</span>
                  <input name="buyerName" maxLength={120} />
                </label>
                <label>
                  Capital involved (NGN)
                  <input
                    name="capital"
                    type="number"
                    min="1"
                    step="1"
                    required
                  />
                </label>
                <p className="panel-helper">
                  New fixed-return records use a 50% profit plus return of
                  capital. This entry does not create or fund an order.
                </p>
                <button
                  className="button button-dark button-wide"
                  type="submit"
                  disabled={addDeal.isPending}
                >
                  Save bale record
                  <ArrowRight size={16} />
                </button>
              </form>
            </div>
            <div className="dashboard-panel compact-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">Keep it current</p>
                  <h2>Post legacy update</h2>
                </div>
                <ChartNoAxesCombined size={20} />
              </div>
              {deals.length ? (
                <form
                  className="form-stack compact-form"
                  onSubmit={createReport}
                >
                  <label>
                    Bale
                    <select
                      name="dealId"
                      value={selectedDeal || String(deals[0].id)}
                      onChange={e => setSelectedDeal(e.target.value)}
                    >
                      {deals.map(d => (
                        <option key={d.id} value={d.id}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="form-row">
                    <label>
                      Items sold
                      <input name="itemsSold" type="number" min="0" required />
                    </label>
                    <label>
                      Sales (NGN)
                      <input name="revenue" type="number" min="0" required />
                    </label>
                  </div>
                  <label>
                    Expenses (NGN)
                    <input name="expenses" type="number" min="0" required />
                  </label>
                  <label>
                    Quick note
                    <input name="note" maxLength={500} />
                  </label>
                  <button
                    className="button button-orange button-wide"
                    type="submit"
                    disabled={addProgress.isPending}
                  >
                    Save progress update
                    <ArrowRight size={16} />
                  </button>
                </form>
              ) : (
                <div className="inline-empty">
                  <p>Add a legacy bale record before posting its update.</p>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="dashboard-footnote">
          <BadgeCheck size={17} /> Historical records remain visible, while new
          funded orders use a 50% profit and 150% total payout model.
        </div>
      </section>
    </SiteShell>
  );
}








