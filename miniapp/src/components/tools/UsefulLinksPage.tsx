"use client";
import { useEffect, useRef, useState } from "react";
import { useT, useLang, useRoyNav } from "@/components/roy/nav";
import { RoyIcon } from "@/components/roy/icons";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  addLinkCategory, listLinkCategories, listUsefulLinks, removeUsefulLink, saveUsefulLink, shortResourceAddress, resourceHost,
  type LinkCategory, type UsefulLink, type UsefulLinkInput,
} from "@/lib/usefulLinks";

const FIELD = "w-full rounded-[10px] border border-line bg-surface px-3 py-2.5 text-base text-ink outline-none focus:border-accent-line focus:ring-2 focus:ring-[var(--ring)]";
const BUTTON = "inline-flex items-center justify-center gap-2 rounded-[10px] border border-line bg-surface px-3 py-2.5 text-sm font-semibold text-ink hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50";
const PRIMARY = "inline-flex items-center justify-center gap-2 rounded-[10px] bg-primary px-4 py-2.5 text-base font-semibold text-primary-foreground focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:opacity-50";
const EMPTY: UsefulLinkInput = { title: "", url: "", description: "", category_id: "other" };
type T = ReturnType<typeof useT>;

function errorMessage(error: unknown, t: T): string {
  const code = error instanceof ApiError ? (error.body as { error?: string })?.error : null;
  if (code === "category_exists") return t("tools.links.thisCategoryAlreadyExists");
  if (code === "invalid_url") return t("tools.links.checkTheAddressUseHttpOrHttps");
  if (code === "invalid_fields") return t("tools.links.checkTheTitleAndRequiredFields");
  if (error instanceof ApiError && error.status === 403) return t("tools.links.onlyTheAuthorCanChangeThisLink");
  return t("tools.links.couldnTSaveChangesTryAgain");
}

function Preview({ link }: { link: UsefulLink }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="relative flex h-32 items-center justify-center overflow-hidden border-b border-line bg-surface-2 text-ink-soft">
      <div className="flex items-center gap-3 px-5">
        <RoyIcon name="link" size={28} />
        <span className="line-clamp-2 break-all text-base font-medium">{resourceHost(link.url)}</span>
      </div>
      {link.has_preview && !failed && (
        // The authenticated image proxy serves bounded raster images without contacting sites from the browser.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/useful-links/${link.id}/preview`} alt="" loading="lazy" referrerPolicy="no-referrer"
          className="absolute inset-0 h-full w-full object-cover" onError={() => setFailed(true)} />
      )}
    </div>
  );
}

export function UsefulLinksPage() {
  const t = useT();
  const lang = useLang();
  const { toast } = useRoyNav();
  const [categories, setCategories] = useState<LinkCategory[]>([]);
  const [links, setLinks] = useState<UsefulLink[]>([]);
  const [category, setCategory] = useState("");
  const [query, setQuery] = useState("");
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const [editing, setEditing] = useState<UsefulLink | "new" | null>(null);
  const [draft, setDraft] = useState<UsefulLinkInput>(EMPTY);
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [categoryName, setCategoryName] = useState("");
  const [deleting, setDeleting] = useState<UsefulLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const id = ++generation.current;
    const timer = setTimeout(() => {
      setLoading(true);
      setLoadError(false);
      Promise.all([listLinkCategories(), listUsefulLinks(query, category)])
        .then(([cats, page]) => {
          if (generation.current !== id) return;
          setCategories(cats); setLinks(page.links); setNextOffset(page.next_offset);
        }).catch(() => { if (generation.current === id) setLoadError(true); })
        .finally(() => { if (generation.current === id) setLoading(false); });
    }, query ? 200 : 0);
    return () => { clearTimeout(timer); generation.current = id + 1; };
  }, [query, category, revision]);

  const categoryLabel = (c?: LinkCategory) => c ? (lang === "en" ? c.name_en ?? c.name : c.name) : t("tools.links.other");
  const openEditor = (link?: UsefulLink) => {
    setDraft(link ? { title: link.title, url: link.url, description: link.description, category_id: link.category_id }
      : { ...EMPTY, category_id: category || "other" });
    setError(""); setEditing(link ?? "new");
  };
  const field = (key: keyof UsefulLinkInput, value: string) => setDraft((prev) => ({ ...prev, [key]: value }));
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try {
      await saveUsefulLink(draft, editing && editing !== "new" ? editing.id : undefined);
      setEditing(null); setRevision((v) => v + 1);
      toast(t("tools.links.linkSaved"));
    } catch (e) { setError(errorMessage(e, t)); }
    finally { setBusy(false); }
  };
  const createCategory = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const added = await addLinkCategory(categoryName);
      setCategories((prev) => [...prev, added]); setCategory(added.id);
      setCategoryOpen(false); setCategoryName(""); setRevision((v) => v + 1);
      toast(t("tools.links.categoryCreated"));
    } catch (e) { setError(errorMessage(e, t)); }
    finally { setBusy(false); }
  };
  const archive = async () => {
    if (!deleting) return;
    setBusy(true); setError("");
    try { await removeUsefulLink(deleting.id); setDeleting(null); setRevision((v) => v + 1); toast(t("tools.links.linkRemoved")); }
    catch (e) { setError(errorMessage(e, t)); }
    finally { setBusy(false); }
  };
  const more = async () => {
    if (nextOffset === null) return;
    const id = generation.current;
    setLoading(true);
    try {
      const page = await listUsefulLinks(query, category, nextOffset);
      if (id === generation.current) { setLinks((prev) => [...prev, ...page.links]); setNextOffset(page.next_offset); }
    } catch { toast(t("tools.links.couldnTLoadLinks")); }
    finally { if (id === generation.current) setLoading(false); }
  };

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-xl text-base text-ink-soft">{t("tools.links.yourTeamSDashboardsSpreadsheetsAndWebsites")}</p>
        <button type="button" className={PRIMARY} onClick={() => openEditor()}><RoyIcon name="plus" size={18} />{t("tools.links.addLink")}</button>
      </div>
      <div className="flex flex-wrap items-center gap-2" aria-label={t("tools.links.linkCategories")}>
        {[{ id: "", name: "", name_en: "" }, ...categories].map((c) => (
          <button key={c.id} type="button" aria-pressed={category === c.id} onClick={() => setCategory(c.id)}
            className={cn(BUTTON, category === c.id && "border-accent-line bg-accent-soft text-accent-ink")}>{c.id ? categoryLabel(c) : t("tools.links.all")}</button>
        ))}
        <button type="button" className={`${BUTTON} border-dashed text-ink-soft`} onClick={() => { setError(""); setCategoryOpen(true); }}>
          <RoyIcon name="plus" size={15} />{t("tools.links.category")}
        </button>
      </div>
      <label className="relative block max-w-lg">
        <span className="sr-only">{t("tools.links.findALink")}</span>
        <RoyIcon name="search" size={18} className="absolute top-3 left-3 text-ink-soft" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} maxLength={100} type="search"
          className={cn(FIELD, "pl-10")} placeholder={t("tools.links.titleAddressOrDescription")} />
      </label>
      <div aria-live="polite">
        {loadError ? <div className="rounded-[12px] border border-line p-5"><p>{t("tools.links.couldnTLoadLinks")}</p><button className={`${BUTTON} mt-3`} onClick={() => setRevision((v) => v + 1)}>{t("tools.links.retry")}</button></div>
          : loading && links.length === 0 ? <p className="py-10 text-ink-soft">{t("tools.links.loadingLinks")}</p>
          : links.length === 0 ? <div className="rounded-[12px] border border-dashed border-line px-6 py-12 text-center">
            <RoyIcon name="link" size={32} className="mx-auto mb-3 text-ink-soft" />
            <h2 className="text-lg font-semibold">{query ? t("tools.links.noLinksFound") : t("tools.links.usefulLinksWillAppearHere")}</h2>
            <p className="mt-2 text-base text-ink-soft">{query ? t("tools.links.tryAnotherSearchOrCategory") : t("tools.links.addADashboardSpreadsheetOrAnotherWork")}</p>
          </div> : <div className="grid grid-cols-1 gap-4 min-[600px]:grid-cols-2 min-[1100px]:grid-cols-3 min-[1400px]:grid-cols-4" aria-busy={loading}>
            {links.map((link) => <article key={link.id} className="group flex flex-col overflow-hidden rounded-[12px] border border-line bg-surface transition-colors hover:border-accent-line">
              <a href={link.url} target="_blank" rel="noopener noreferrer" className="block flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]" aria-label={t("tools.links.openLabel", { title: link.title })}>
                <Preview key={link.url} link={link} />
                <div className="space-y-2 px-4 pt-4">
                  <span className="text-xs font-medium text-accent-ink">{categoryLabel(categories.find((c) => c.id === link.category_id))}</span>
                  <h2 className="line-clamp-2 text-lg leading-snug font-semibold text-ink group-hover:text-accent-ink">{link.title}</h2>
                  <p className="truncate text-sm text-ink-soft">{shortResourceAddress(link.url)}</p>
                  {link.description && <p className="line-clamp-2 text-sm leading-relaxed text-ink-soft">{link.description}</p>}
                </div>
              </a>
              <div className="mt-4 flex min-h-10 items-center justify-between gap-2 border-t border-line px-4 py-2">
                <span className="truncate text-xs text-ink-soft">{link.owner_name || t("tools.links.teamMember")}</span>
                {link.can_manage && <div className="flex gap-2">
                  <button className="p-1 text-ink-soft hover:text-ink" onClick={() => openEditor(link)} aria-label={t("tools.links.editLabel", { title: link.title })}><RoyIcon name="pencil" size={17} /></button>
                  <button className="p-1 text-ink-soft hover:text-ink" onClick={() => { setError(""); setDeleting(link); }} aria-label={t("tools.links.removeLabel", { title: link.title })}><RoyIcon name="trash" size={17} /></button>
                </div>}
              </div>
            </article>)}
          </div>}
      </div>
      {nextOffset !== null && !loadError && <button className={BUTTON} onClick={more} disabled={loading}>{t("tools.links.showMore")}</button>}

      <Dialog open={editing !== null} onOpenChange={(open) => { if (!open && !busy) setEditing(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogTitle className="pr-8 text-xl font-semibold">{editing === "new" ? t("tools.links.addLink") : t("tools.links.editLink")}</DialogTitle>
          <form onSubmit={save} className="space-y-4">
            <label className="block space-y-1.5"><span>{t("tools.links.title")}</span><input className={FIELD} value={draft.title} onChange={(e) => field("title", e.target.value)} maxLength={160} required placeholder={t("tools.links.forExampleSalesByCountry")} /></label>
            <label className="block space-y-1.5"><span>{t("tools.links.address")}</span><input className={FIELD} value={draft.url} onChange={(e) => field("url", e.target.value)} maxLength={2048} required inputMode="url" placeholder={t("tools.links.urlPlaceholder")} /></label>
            <label className="block space-y-1.5"><span>{t("tools.links.category")}</span><select className={FIELD} value={draft.category_id} onChange={(e) => field("category_id", e.target.value)}>{categories.map((c) => <option key={c.id} value={c.id}>{categoryLabel(c)}</option>)}</select></label>
            <label className="block space-y-1.5"><span>{t("tools.links.description")}</span><textarea className={FIELD} value={draft.description} onChange={(e) => field("description", e.target.value)} maxLength={2000} rows={3} placeholder={t("tools.links.whatCanBeFoundHereOptional")} /></label>
            <p className="text-sm text-ink-soft">{t("tools.links.yourTeamWillSeeThisLinkA")}</p>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <button className={`${PRIMARY} w-full`} disabled={busy}>{busy ? t("tools.links.saving") : t("tools.links.saveLink")}</button>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={categoryOpen} onOpenChange={(open) => { if (!busy) setCategoryOpen(open); }}>
        <DialogContent><DialogTitle className="text-xl font-semibold">{t("tools.links.newCategory")}</DialogTitle>
          <form onSubmit={createCategory} className="space-y-4"><label className="block space-y-1.5"><span>{t("tools.links.categoryName")}</span><input className={FIELD} value={categoryName} onChange={(e) => setCategoryName(e.target.value)} maxLength={60} required /></label>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}<button className={`${PRIMARY} w-full`} disabled={busy}>{t("tools.links.createCategory")}</button>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(open) => { if (!open && !busy) setDeleting(null); }}>
        <DialogContent><DialogTitle className="text-xl font-semibold">{t("tools.links.removeLink")}</DialogTitle><p className="break-words text-base">{deleting?.title}</p><p className="text-sm text-ink-soft">{t("tools.links.itWillDisappearFromTheDirectoryAnd")}</p>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}<button className={PRIMARY} onClick={archive} disabled={busy}>{t("tools.links.removeLinkText")}</button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
