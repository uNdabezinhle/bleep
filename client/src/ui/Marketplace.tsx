import { useEffect, useState } from "react";
import { api } from "../net/api";
import { formatShortId } from "../protocol/keys";

const categories = ["electronics", "home", "clothing", "books", "sports", "other"];
type Listing = { id: string; title: string; description: string; category: string; price_cents: number; mine: boolean; seller_handle?: string; seller_short_id?: string };
type Page = { items: Listing[]; next: number | null };

export function Marketplace({ token }: { token: string }) {
  const [page, setPage] = useState<Page | null>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [listingCategory, setListingCategory] = useState("other");
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const money = new Intl.NumberFormat("en-ZA", { style: "currency", currency: "ZAR" });

  async function browse(offset = 0) {
    const q = new URLSearchParams({ q: query, offset: String(offset) });
    if (category) q.set("category", category);
    const next = await api.marketplace(token, `?${q}`) as Page;
    setPage((previous) => ({ ...next, items: offset ? [...(previous?.items ?? []), ...next.items] : next.items }));
  }
  async function act(action: () => Promise<void>) {
    setBusy(true); setMessage("");
    try { await action(); }
    catch (e) { setMessage((e as Error).message.startsWith("404") ? "Marketplace pilot is unavailable." : "Could not complete the Marketplace request."); }
    finally { setBusy(false); }
  }
  useEffect(() => { void act(() => browse()); }, [token]);
  return <div className="pane updates-pane">
    <h1 className="pane-title">BleepMarketplace</h1>
    <p className="note">Browse physical goods and contact sellers in Bleep. Checkout is unavailable in this pilot.</p>
    {message && <p role="status">{message}</p>}
    <form className="channel-form" onSubmit={(e) => { e.preventDefault(); void act(() => browse()); }}>
      <input aria-label="Search listings" placeholder="Search listings" maxLength={90} value={query} onChange={(e) => setQuery(e.target.value)} />
      <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
        <option value="">All categories</option>{categories.map((item) => <option key={item}>{item}</option>)}
      </select>
      <button className="ghost top-action" disabled={busy}>Search</button>
    </form>
    {page && <details className="update-section"><summary>Create a listing</summary>
      <form className="community-form" onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          if (!/^\d{1,6}(\.\d{1,2})?$/.test(price)) { setMessage("Enter a valid price in rand."); return; }
          const [rands, cents = ""] = price.split(".");
          await api.marketplace(token, "", "POST", {
            title: title.trim(), description: description.trim(), category: listingCategory,
            price_cents: Number(rands) * 100 + Number(cents.padEnd(2, "0")),
          });
          setTitle(""); setDescription(""); setPrice(""); await browse(); setMessage("Listing published.");
        });
      }}>
        <label>Title <input required minLength={3} maxLength={90} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>Description <textarea required maxLength={1200} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        <label>Category <select value={listingCategory} onChange={(e) => setListingCategory(e.target.value)}>{categories.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Price (ZAR) <input required inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></label>
        <button className="primary" disabled={busy}>Publish listing</button>
      </form>
    </details>}
    {page && !page.items.length && <p className="note">No listings found.</p>}
    {page?.items.map((listing) => {
      const contact = listing.seller_handle ? "@" + listing.seller_handle : listing.seller_short_id ? formatShortId(listing.seller_short_id) : null;
      return <article className="update-section community-post" key={listing.id}>
        <div className="pane-heading"><h2>{listing.title}</h2><strong>{money.format(listing.price_cents / 100)}</strong></div>
        <p>{listing.description}</p><p className="note">{listing.category}</p>
        {listing.mine ? <button className="ghost top-action" disabled={busy} onClick={() => {
          if (window.confirm("Close this listing?")) void act(async () => { await api.marketplace(token, `/${listing.id}`, "DELETE"); await browse(); });
        }}>Close listing</button> :
          contact && <button className="ghost top-action" onClick={() => void act(async () => {
            await navigator.clipboard.writeText(contact); setMessage("Seller contact copied. Add it from Chats.");
          })}>Copy seller contact</button>}
      </article>;
    })}
    {page?.next != null && <button className="ghost top-action" disabled={busy} onClick={() => void act(() => browse(page.next!))}>More listings</button>}
  </div>;
}
