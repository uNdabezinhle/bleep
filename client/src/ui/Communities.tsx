import { useEffect, useState } from "react";
import { EmojiComposer } from "./EmojiPicker";
import { api } from "../net/api";

type Room = { id: string; name: string; description: string; joined: boolean; owner: boolean };
type Post = { id: string; name: string; text: string; at: string; media?: boolean };
type Page<T> = { items: T[]; next: number | null };
const empty = { items: [], next: null };

function Attachment({ token, path }: { token: string; path: string }) {
  const [media, setMedia] = useState<{ url: string; video: boolean } | null>(null);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!requested) return;
    let live = true;
    let url: string | undefined;
    void api.communityMedia(token, path).then((blob) => {
      if (!live) return;
      url = URL.createObjectURL(blob);
      setMedia({ url, video: blob.type === "video/mp4" });
    }).catch(() => { if (live) setError(true); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [requested, token, path]);
  if (media) return media.video ? <video className="community-media" controls src={media.url} /> :
    <img className="community-media" alt="Image attached to this post" src={media.url} />;
  return requested ? <p className="note" role="status">{error ? "Attachment unavailable." : "Loading attachment…"}</p> :
    <button className="ghost top-action" onClick={() => setRequested(true)}>View attachment</button>;
}

export function Communities({ token, name }: { token: string; name: string }) {
  const [rooms, setRooms] = useState<Page<Room>>(empty);
  const [posts, setPosts] = useState<Page<Post>>(empty);
  const [comments, setComments] = useState<Page<Post>>(empty);
  const [room, setRoom] = useState<Room | null>(null);
  const [post, setPost] = useState<Post | null>(null);
  const [q, setQ] = useState("");
  const [draft, setDraft] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [report, setReport] = useState<{ id: string; reason: string } | null>(null);
  const [busy, setBusy] = useState(true);
  const [notice, setNotice] = useState("");
  const [available, setAvailable] = useState(false);
  const send = (path = "", method = "GET", body?: unknown) => api.community(token, path, method, body);
  const communityPath = room ? `/${room.id}` : "";
  const postPath = post ? `${communityPath}/posts/${post.id}` : "";

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    try { await work(); }
    catch (error) {
      const message = (error as Error).message;
      const json = message.indexOf("{");
      if (json >= 0) {
        try {
          const detail = JSON.parse(message.slice(json)).detail;
          if (typeof detail === "string") { setNotice(detail); return; }
        } catch { /* network errors have no JSON */ }
      }
      setNotice("Could not complete the request. Try again.");
    } finally { setBusy(false); }
  }

  async function discover(query: string, offset = 0) {
    const page = await send(`?q=${encodeURIComponent(query)}&offset=${offset}`) as Page<Room>;
    setRooms((prev) => ({ ...page, items: offset ? [...prev.items, ...page.items] : page.items }));
    setAvailable(true);
  }

  async function open(id: string, target?: string) {
    const [item, page] = await Promise.all([send(`/${id}`), send(`/${id}/posts`)]);
    setPosts(page);
    setRoom(item);
    setPost(null);
    setDraft("");
    setFile(null);
    if (target) await showPost(id, target);
  }

  async function showPost(id: string, target: string) {
    const detail = await send(`/${id}/posts/${target}`) as Page<Post> & { post: Post };
    setPost(detail.post);
    setComments(detail);
    setDraft("");
    setReport(null);
  }

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const id = params.get("community");
    const target = params.get("post");
    void act(async () => {
      await discover("");
      if (id && /^[a-f0-9]{32}$/.test(id)) await open(id, target && /^[a-f0-9]{32}$/.test(target) ? target : undefined);
    });
  }, [token]);

  function postCard(item: Post, isComment = false) {
    return <article className="update-section community-post" key={item.id}>
      <div className="pane-heading"><strong>{item.name}</strong><time className="note" dateTime={item.at}>{new Date(item.at.endsWith("Z") || item.at.includes("+") ? item.at : item.at + "Z").toLocaleString()}</time></div>
      <p>{item.text}</p>
      {item.media && <Attachment token={token} path={`${communityPath}/posts/${item.id}`} />}
      {!isComment && room && !post && <button className="ghost top-action" disabled={busy} onClick={() => void act(() => showPost(room.id, item.id))}>Open discussion</button>}
      {!isComment && room && <button className="ghost top-action" disabled={busy} onClick={() => void act(async () => {
        const url = new URL("/app", location.origin);
        url.searchParams.set("community", room.id);
        url.searchParams.set("post", item.id);
        await navigator.clipboard.writeText(url.href);
        setNotice("Post link copied.");
      })}>Copy link</button>}
      <button className="ghost top-action" disabled={busy} onClick={() => setReport({ id: item.id, reason: "" })}>Report</button>
      {room?.owner && <button className="ghost top-action" disabled={busy} onClick={() => {
        if (!window.confirm("Remove this content from the community?")) return;
        void act(async () => {
          await send(`${communityPath}/posts/${item.id}`, "DELETE");
          if (isComment && post) await showPost(room.id, post.id);
          else await open(room.id);
        });
      }}>Remove</button>}
    </article>;
  }

  return <div className="pane updates-pane">
    <h1 className="pane-title">Communities</h1>
    <p className="note">Community posts are visible to signed-in Bleep members.</p>
    {notice && <p role="status">{notice}</p>}
    {!available ? <button className="ghost top-action" disabled={busy} onClick={() => void act(() => discover(q))}>{busy ? "Loading…" : "Retry"}</button> : !room ? <>
      <form className="channel-form" onSubmit={(e) => { e.preventDefault(); void act(() => discover(q)); }}>
        <input aria-label="Search communities" value={q} maxLength={60} onChange={(e) => setQ(e.target.value)} placeholder="Search communities" />
        <button className="ghost top-action" disabled={busy}>Search</button>
      </form>
      <section className="update-section"><h2>Explore</h2>
        {!rooms.items.length && !busy && <p className="note">No communities found.</p>}
        {rooms.items.map((item) => <button className="row discovery-row" disabled={busy} key={item.id} onClick={() => void act(() => open(item.id))}>
          <span className="channel-mark" aria-hidden="true">{item.name[0]}</span>
          <span className="grow"><strong>{item.name}</strong><br />{item.description}</span><span>{item.joined ? "Joined" : "›"}</span>
        </button>)}
        {rooms.next != null && <button className="ghost top-action" disabled={busy} onClick={() => void act(() => discover(q, rooms.next!))}>More communities</button>}
      </section>
      <details className="update-section"><summary>Create a community</summary>
        <form className="community-form" onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            const created = await send("", "POST", { name: title, description }) as Room;
            setTitle(""); setDescription("");
            await open(created.id);
          });
        }}>
          <label>Name <input required minLength={2} maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <label>Description <textarea maxLength={400} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
          <button className="primary" disabled={busy}>Create community</button>
        </form>
      </details>
    </> : <>
      <button className="ghost top-action" disabled={busy} onClick={() => void act(async () => {
        if (post) await open(room.id);
        else { setRoom(null); setReport(null); await discover(q); }
      })}>{post ? "Back to feed" : "Back to Explore"}</button>
      <section className="update-section"><h2>{room.name}</h2><p>{room.description}</p>
        {!room.owner && <button className="ghost top-action" disabled={busy} onClick={() => void act(async () => {
          const result = await send(`${communityPath}/membership`, room.joined ? "DELETE" : "PUT");
          setRoom({ ...room, joined: result.joined });
        })}>{room.joined ? "Leave community" : "Join community"}</button>}
        {room.owner && !post && <button className="ghost top-action" disabled={busy} onClick={() => {
          if (!window.confirm("Close this community? Its posts will no longer be available.")) return;
          void act(async () => { await send(communityPath, "DELETE"); setRoom(null); await discover(q); });
        }}>Close community</button>}
      </section>
      {post && postCard(post)}
      {room.joined && <form className="update-section community-form" onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          if (file && file.size > 4 * 1024 * 1024) throw new Error("Attachments are limited to 4 MiB.");
          const created = await send(post ? `${postPath}/comments` : `${communityPath}/posts`, "POST", { name, text: draft }) as Post;
          if (!post && file) {
            try { await api.uploadCommunityMedia(token, `${communityPath}/posts/${created.id}`, file); }
            catch { await open(room.id); setNotice("Post published. Its attachment could not be uploaded."); return; }
          }
          if (post) await showPost(room.id, post.id);
          else await open(room.id);
        });
      }}>
        <EmojiComposer value={draft} onChange={setDraft} limit={4000}><label>{post ? "Add a comment" : "Write a post"}<textarea required maxLength={4000} value={draft} onChange={(e) => setDraft(e.target.value)} /></label></EmojiComposer>
        {!post && <label>Image or video (up to 4 MiB)<input type="file" accept="image/png,image/jpeg,image/webp,video/mp4" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>}
        <button className="primary" disabled={busy || !draft.trim()}>{post ? "Comment" : "Publish post"}</button>
      </form>}
      {report && <form className="update-section community-form" onSubmit={(e) => {
        e.preventDefault();
        void act(async () => {
          await send(`${communityPath}/posts/${report.id}/report`, "PUT", { reason: report.reason });
          setReport(null); setNotice("Report submitted.");
        });
      }}>
        <label>Reason for reporting<textarea required maxLength={400} value={report.reason} onChange={(e) => setReport({ ...report, reason: e.target.value })} /></label>
        <button className="ghost top-action" disabled={busy}>Submit report</button>
        <button className="ghost top-action" type="button" onClick={() => setReport(null)}>Cancel</button>
      </form>}
      <h2>{post ? "Comments" : "Latest posts"}</h2>
      {(post ? comments : posts).items.map((item) => postCard(item, !!post))}
      {!(post ? comments : posts).items.length && <p className="note">{post ? "No comments yet." : "No posts yet."}</p>}
      {(post ? comments : posts).next != null && <button className="ghost top-action" disabled={busy} onClick={() => void act(async () => {
        const current = post ? comments : posts;
        const page = await send(`${post ? postPath : communityPath + "/posts"}?offset=${current.next}`) as Page<Post>;
        (post ? setComments : setPosts)({ ...page, items: [...current.items, ...page.items] });
      })}>Load more</button>}
    </>}
  </div>;
}
