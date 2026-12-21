import { tagColor, tagName } from "../lib/tags";
import { useSettings } from "../state/settings";

/** The colour tags of an item, as small overlapping dots after its name. */
export function TagDots({ path }: { path: string }) {
  const ids = useSettings((s) => s.tags[path.toLowerCase()]);
  if (!ids?.length) return null;
  return (
    <span className="tag-dots" title={ids.map(tagName).join(", ")}>
      {ids.map((id) => (
        <i key={id} style={{ background: tagColor(id) }} />
      ))}
    </span>
  );
}
