import { Fragment } from 'react';

/** The newline that ends an empty line. Selecting it would paint a thin stub. */
export function EmptyLineBreak() {
  return <span className="selection:bg-transparent">{'\n'}</span>;
}

/** Code without highlighting, its empty lines ended by `EmptyLineBreak`. */
export function PlainCode({ code }: { code: string }) {
  return code.split(/(?<=^|\n)\n/).map((part, index) => (
    <Fragment key={index}>
      {index > 0 && <EmptyLineBreak />}
      {part}
    </Fragment>
  ));
}
