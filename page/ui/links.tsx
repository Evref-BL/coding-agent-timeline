import { env } from "../environment.ts";
// The links shared, in Export's box: what came of the last one, and the list
// of them, each to open, copy and stop.

import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { daysKept, type NamedLink } from "../../browser/share.ts";
import { REPORT } from "../data.ts";
import { dfDay } from "../format.ts";
import { dropLink, keepName, linkSaid, links, nameKnown, stopLink } from "../links.ts";
import { Copy } from "./parts.tsx";
import { removeRow } from "./popover.tsx";

function Row({ link }: { link: NamedLink }) {
  const [stopping, setStopping] = useState(false);
  const { origin } = new URL(link.link);
  const stop = async (button: HTMLButtonElement) => {
    if (stopping) return;
    setStopping(true);
    const stopped = await stopLink(link);
    setStopping(false);
    if (!stopped) return;
    // The focus goes on to the next row's, unless it left meanwhile.
    if (env.active() === button) removeRow(button, () => dropLink(link));
    else dropLink(link);
  };
  return (
    <li>
      <a class="what" href={link.link} target="_blank" rel="noreferrer">
        {link.title}
      </a>
      <span class="when">{`until ${dfDay.format(link.until)}`}</span>
      <Copy text={link.link} tag="link" of={`the link to ${link.title}`} />
      {origin === env.share ? (
        <button
          class="btn"
          data-stop=""
          aria-label={`Stop sharing ${link.title}`}
          aria-disabled={stopping}
          onClick={(e) => void stop(e.currentTarget)}
        >
          {stopping ? "Stopping…" : "Stop"}
        </button>
      ) : (
        <span class="note">{`Stop it from a page built with "share": "${origin}" in config.json.`}</span>
      )}
    </li>
  );
}

/** What Copy a link does, what came of it, and the links shared. */
export function Links() {
  const said = linkSaid.value,
    list = links.value;
  // The box scrolls, and what is said may come under its edge.
  const told = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (said) told.current?.scrollIntoView({ block: "nearest" });
  }, [said]);
  if (env.share === null) return null;
  // A report blanks your name already. An export blanks it where the page
  // knows it, unless Export keeps it.
  const blanked = REPORT || (nameKnown && !keepName.value) ? "Secrets, emails and your name" : "Secrets and emails";
  return (
    <>
      <p ref={told} class={said?.failed ? "note warn" : "note"} role="status" id="expLinkSaid">
        {said?.text}
      </p>
      <p class="note">
        {`Anyone who has the link can open it, for ${daysKept} days. ${new URL(env.share).host} keeps it encrypted and is not given the key. ${blanked} are blanked in it, as a best effort.`}
      </p>
      {list.length > 0 && (
        <>
          <h4>Links shared</h4>
          <ul class="list links">
            {list.map((link) => (
              <Row key={link.link} link={link} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}
