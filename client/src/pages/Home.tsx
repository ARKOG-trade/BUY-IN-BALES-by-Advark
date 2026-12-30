import { useMemo, useState } from "react";
import {
  ArrowRight,
  Info,
  MapPin,
  PackagePlus,
  Search,
  ShoppingCart,
} from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import SiteShell from "@/components/SiteShell";
import { trpc } from "@/lib/trpc";
import { useMarketplaceCart } from "@/contexts/MarketplaceCartContext";
type Listing = {
  id: number;
  supplierId: number;
  title: string;
  category: string;
  grade: string;
  description: string;
  imageUrl: string | null;
  images: string[];
  baleOrigin: string | null;
  weightKg: string | null;
  quantityAvailable: number;
  price: string;
  currency: "NGN";
  location: string;
  supplierName: string;
  supplierLocation: string;
  createdAt: Date;
};

export default function Home() {
  const [search, setSearch] = useState("");
  const [selectedGalleryIndexes, setSelectedGalleryIndexes] = useState<
    Record<number, number>
  >({});
  const [expandedDetails, setExpandedDetails] = useState<Record<number, boolean>>({});
  const listings = (trpc as any).marketplace.listings.useQuery({
    search: search.trim() || undefined,
  });
  const { addItem } = useMarketplaceCart();
  const rows: Listing[] = useMemo(
    () => (listings.data ?? []) as Listing[],
    [listings.data]
  );
  return (
    <SiteShell>
      <section className="marketplace-page">
        <div className="catalogue-toolbar" id="marketplace-listings">
          <label className="catalogue-search">
            <Search size={18} />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search bales, grades or locations"
              aria-label="Search listings"
            />
          </label>
          <span>
            {rows.length} published {rows.length === 1 ? "listing" : "listings"}
          </span>
        </div>
        {listings.isLoading ? (
          <div className="catalogue-state">Loading published bales...</div>
        ) : listings.isError ? (
          <div className="catalogue-state">
            We couldn't load the catalogue. Please try again shortly.
          </div>
        ) : rows.length === 0 ? (
          <div className="catalogue-empty">
            <PackagePlus size={28} />
            <h2>No published bales yet</h2>
            <p>
              There are no supplier listings available right now. Check back
              later, or register as a supplier to publish a bale.
            </p>
            <Link
              href="/register?role=supplier"
              className="text-link text-link-ink"
            >
              Register as a supplier <ArrowRight size={15} />
            </Link>
          </div>
        ) : (
          <div className="catalogue-grid">
            {rows.map(item => {
              const gallery =
                Array.isArray(item.images) && item.images.length
                  ? item.images
                  : item.imageUrl
                    ? [item.imageUrl]
                    : [];
              const storedIndex = selectedGalleryIndexes[item.id] ?? 0;
              const selectedIndex =
                storedIndex < gallery.length ? storedIndex : 0;
              const selectedImage = gallery[selectedIndex];
              return (
                <article className="catalogue-card" key={item.id}>
                  {selectedImage ? (
                    <img
                      className="catalogue-image"
                      src={selectedImage}
                      alt={`${item.title} photo ${selectedIndex + 1}`}
                    />
                  ) : (
                    <div className="catalogue-image catalogue-image-empty">
                      <PackagePlus size={30} />
                      <span>Supplier listing</span>
                    </div>
                  )}
                  {gallery.length > 0 && (
                    <div
                      className="catalogue-thumbnails"
                      role="group"
                      aria-label={`Photos for ${item.title}`}
                    >
                      {gallery.map((image, index) => (
                        <button
                          className={`catalogue-thumbnail${selectedIndex === index ? " is-selected" : ""}`}
                          type="button"
                          key={`${item.id}-${index}-${image}`}
                          aria-label={`View photo ${index + 1} for ${item.title}`}
                          aria-pressed={selectedIndex === index}
                          onClick={() =>
                            setSelectedGalleryIndexes(current => ({
                              ...current,
                              [item.id]: index,
                            }))
                          }
                        >
                          <img src={image} alt="" aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="catalogue-card-body catalogue-desktop-body">
                    <p className="catalogue-supplier">{item.supplierName}</p>
                    <h2>{item.title}</h2>
                    <p className="catalogue-grade">{item.category}{item.grade ? ` · ${item.grade}` : ""}</p>
                    <p className="catalogue-location"><MapPin size={15} />{item.location}</p>
                    {(item.baleOrigin || item.weightKg) && (
                      <p className="catalogue-grade">
                        {item.baleOrigin ? `Bale origin: ${item.baleOrigin}` : ""}
                        {item.baleOrigin && item.weightKg ? " · " : ""}
                        {item.weightKg ? `${item.weightKg} kg per bale` : ""}
                      </p>
                    )}
                    <div className="catalogue-card-meta">
                      <span>{item.quantityAvailable} available</span>
                      <strong>{item.currency} {Number(item.price).toLocaleString("en-NG")}</strong>
                    </div>
                    <button className="button button-orange button-wide" type="button"
                      disabled={item.quantityAvailable < 1}
                      onClick={() => { addItem(item.id); toast.success("Bale added to your cart."); }}>
                      <ShoppingCart size={16} /> Add to cart
                    </button>
                  </div>
                  <div className="catalogue-card-body catalogue-mobile-body">
                    <h2>{item.title}</h2>
                    <div className="catalogue-mobile-actions">
                      <button className="catalogue-info-button" type="button"
                        aria-label={`More information about ${item.title}`}
                        aria-expanded={!!expandedDetails[item.id]}
                        onClick={() => setExpandedDetails(current => ({ ...current, [item.id]: !current[item.id] }))}>
                        <Info size={17} />
                      </button>
                      <button className="catalogue-mobile-cart" type="button"
                        disabled={item.quantityAvailable < 1}
                        onClick={() => { addItem(item.id); toast.success("Bale added to your cart."); }}>
                        <ShoppingCart size={14} /> Add
                      </button>
                    </div>
                    <div className="catalogue-mobile-price">
                      {item.currency} {Number(item.price).toLocaleString("en-NG")}
                    </div>
                    {expandedDetails[item.id] && (
                      <div className="catalogue-mobile-details">
                        <p><strong>Category:</strong> {item.category}</p>
                        <p><strong>Grade:</strong> {item.grade || "Not specified"}</p>
                        <p><strong>Origin:</strong> {item.baleOrigin || "Not specified"}</p>
                        <p><strong>Weight:</strong> {item.weightKg ? `${item.weightKg} kg` : "Not specified"}</p>
                        <p><strong>Available:</strong> {item.quantityAvailable}</p>
                        <p><strong>Supplier location:</strong> {item.supplierLocation || item.location}</p>
                        <p><strong>Description:</strong> {item.description || "No additional description."}</p>
                      </div>
                    )}
                  </div>                </article>
              );
            })}
          </div>
        )}
      </section>
    </SiteShell>
  );
}





