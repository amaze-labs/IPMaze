/** The rows a long table leaves out (`useRowWindow`, #615), as one empty row
 *  of their height. */
export function TableGap({ height, colSpan }: { height: number; colSpan: number }) {
  return (
    <tr aria-hidden className="max-md:block">
      <td colSpan={colSpan} className="max-md:block p-0" style={{ height }} />
    </tr>
  );
}
