import { exportAll } from "@/api/endpoints/transfer";

/** Save a workspace's export as a file, whichever one is open: `tenant` null is
 *  Personal, a shared one brings its `name` for the file's. */
export async function downloadExport(tenant: string | null, name?: string): Promise<void> {
  const doc = await exportAll({ tenant });
  const date = new Date().toISOString().slice(0, 10);
  const slug = name === undefined
    ? ""
    : `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "tenant"}-`;
  const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `ipmaze-${slug}export-${date}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
