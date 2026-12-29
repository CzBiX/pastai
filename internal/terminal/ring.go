package terminal

// ring keeps the end of an output. Positions count from the start of the output.
type ring struct {
	size       int
	data       []byte
	start, end int64
}

// at is where a position is in data, which grows until it has its full size.
func (r *ring) at(position int64) int { return int(position % int64(r.size)) }

// write appends p. What falls out of the ring goes to lost, in order.
func (r *ring) write(p []byte, lost func([]byte)) {
	if r.data == nil {
		// Not from the first byte: a restored output starts anywhere.
		r.data = make([]byte, r.size)
	}
	if over := int(r.end-r.start) + len(p) - r.size; over > 0 {
		for kept := min(over, int(r.end-r.start)); kept > 0; {
			part := r.peek(r.start, kept)
			lost(part)
			r.start += int64(len(part))
			kept -= len(part)
			over -= len(part)
		}
		if over > 0 {
			lost(p[:over])
			p = p[over:]
			r.start += int64(over)
			r.end = r.start
		}
	}
	for len(p) > 0 {
		n := copy(r.data[r.at(r.end):], p)
		r.end += int64(n)
		p = p[n:]
	}
}

// peek returns up to limit bytes from a position, fewer where the ring wraps.
// They change with the next write.
func (r *ring) peek(from int64, limit int) []byte {
	at := r.at(from)
	return r.data[at : at+min(limit, int(r.end-from), r.size-at)]
}
