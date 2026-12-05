import { ContextMenu as ContextMenuPrimitive } from "@base-ui/react/context-menu";
import { Highlighter, type LucideIcon } from "lucide-react";
import { Fragment, useMemo } from "react";
import { HIGHLIGHT_COLORS, type HighlightColor } from "../../../shared/annotations";
import { MARK_BG } from "./page-view";
import { cx } from "./ui";
import { ContextMenu, ContextMenuContent, ContextMenuGroup, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator } from "./ui/context-menu";

export interface PageMenuItem {
  label: string;
  icon: LucideIcon;
  danger?: boolean;
  onSelect: () => void;
}

export interface PageMenuGroup {
  /** Named when the menu can hold more than one group, so two "Copy passage" items can be told apart. */
  label?: string;
  /** The highlight's colour, dotted beside the label. */
  mark?: HighlightColor;
  /** The selection's colour row, as in the selection toolbar. */
  onHighlight?: (color: HighlightColor) => void;
  items: PageMenuItem[];
}

const COLOR_NAMES: Record<HighlightColor, string> = { yellow: "yellow", green: "green", pink: "pink", blue: "blue" };

/**
 * The page's right-click menu, shadcn's context menu opened at the pointer. The reader decides when
 * it opens (only over a selection or an annotation); Base UI gives it arrow keys, Enter, Esc and
 * typeahead, and closes it on a pick or a click elsewhere.
 */
export const PageContextMenu = ({
  open,
  point,
  groups,
  onOpenChange,
  returnFocus,
}: {
  open: boolean;
  point: { x: number; y: number };
  groups: PageMenuGroup[];
  onOpenChange: (open: boolean) => void;
  /** Where focus goes once the menu has closed, unless what was picked moved it somewhere (the note editor). */
  returnFocus: () => HTMLElement | null;
}) => {
  const anchor = useMemo(() => ({ getBoundingClientRect: () => new DOMRect(point.x, point.y, 0, 0) }), [point.x, point.y]);
  return (
    <ContextMenu
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(opened) => {
        if (opened) return;
        // Once the popup has gone, and unless what was picked moved focus on (into the note editor, say).
        requestAnimationFrame(() => {
          const lost = document.activeElement === document.body || document.activeElement === null;
          if (lost) returnFocus()?.focus({ preventScroll: true });
        });
      }}
    >
      <ContextMenuContent
        anchor={anchor}
        side="bottom"
        alignOffset={0}
        collisionPadding={8}
        aria-label="Page actions"
        data-page-menu
        // Base UI would hand focus to the first control inside the page; it goes back to the page itself instead.
        finalFocus={false}
        className="w-56"
      >
        {groups.map((group, i) => (
          <Fragment key={group.label ?? i}>
            {i > 0 && <ContextMenuSeparator />}
            <ContextMenuGroup>
              {group.label && (
                <ContextMenuLabel data-group-label className="flex items-center gap-1.5">
                  {group.mark && <span aria-hidden className={cx("size-2 rounded-full", MARK_BG[group.mark])} />}
                  {group.label}
                </ContextMenuLabel>
              )}
              {group.onHighlight && <ColorRow onHighlight={group.onHighlight} />}
              {group.items.map((item) => (
                <ContextMenuItem key={item.label} variant={item.danger ? "destructive" : "default"} onClick={item.onSelect}>
                  <item.icon aria-hidden />
                  {item.label}
                </ContextMenuItem>
              ))}
            </ContextMenuGroup>
          </Fragment>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
};

const ColorRow = ({ onHighlight }: { onHighlight: (color: HighlightColor) => void }) => (
  <div className="flex items-center gap-1.5 px-1.5 py-1 text-sm select-none">
    <Highlighter aria-hidden className="size-4 shrink-0 text-ink-2" />
    <span className="flex-1">Highlight</span>
    {HIGHLIGHT_COLORS.map((color) => (
      <ContextMenuPrimitive.Item
        key={color}
        aria-label={`Highlight ${COLOR_NAMES[color]}`}
        onClick={() => onHighlight(color)}
        className={cx(
          "size-5 shrink-0 rounded-full ring-1 ring-line ring-offset-popover outline-hidden transition-[box-shadow] duration-pop ease-out data-highlighted:ring-2 data-highlighted:ring-ink-3 data-highlighted:ring-offset-2",
          MARK_BG[color],
        )}
      />
    ))}
  </div>
);
