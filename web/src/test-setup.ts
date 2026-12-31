// @xterm/addon-unicode-graphemes decodes its table with `Buffer` where there is one, then reads the header from the
// start of the underlying memory. Node shares that memory between small buffers, so the addon would read what another
// one left there: it fails to load, hangs or has wrong widths, depending on chance. Browsers have no `Buffer`.
Buffer.poolSize = 0;
