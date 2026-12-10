// Reader for Photoshop brush files (.abr): the sampled (bitmap) tips, with
// what the presets say about them.
//
// Format sources:
// - Adobe's "Photoshop File Formats Specification"
//   (https://www.adobe.com/devnet-apps/photoshop/fileformatashtml/): the
//   Descriptor structure (Action Descriptors, used by the "desc" block), the
//   Virtual Memory Array List (the bitmap container of a "samp" entry) and the
//   PackBits run-length compression.
// - brush-viewer by Jason Lai (https://github.com/jlai/brush-viewer, MIT), as a
//   reference for the block layout of versions 6 and 10.
// - The bytes of real files, for everything the two leave open (the flat list
//   of versions 1 and 2, the names, the preset fields used here).
//
// Layout in short (all numbers big-endian):
// - u16 version, u16 subversion (versions 1 and 2: the brush count).
// - Versions 1 and 2: a flat list of records, each a type (1 computed,
//   2 sampled) and a body length, then the body.
// - Versions 6 and 10: "8BIM" blocks, each a four-letter key and a u32 length,
//   padded to 4 bytes. "samp" holds one entry per bitmap (a u32 length, a
//   Pascal string UUID, the bitmap), "desc" one descriptor whose "Brsh" list
//   holds the presets; a preset names its bitmap by that UUID.

const MAX_PIXELS = 64 * 1024 * 1024;
const END_TEXT = "the file ends in the middle of a brush";

function endError() {
    return new Error(END_TEXT);
}

// ---------------------------------------------------------------------------
// Byte access. Every read checks the limit it is given and throws END_TEXT
// past it.

class Reader {
    constructor(bytes, pos, end) {
        this.b = bytes;
        this.pos = pos;
        this.end = end;
    }

    need(n) {
        if (n < 0 || this.pos + n > this.end) throw endError();
    }

    u8() {
        this.need(1);
        return this.b[this.pos++];
    }

    u16() {
        this.need(2);
        const b = this.b, p = this.pos;
        this.pos = p + 2;
        return (b[p] << 8) | b[p + 1];
    }

    u32() {
        this.need(4);
        const b = this.b, p = this.pos;
        this.pos = p + 4;
        return b[p] * 0x1000000 + ((b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]);
    }

    i32() {
        const v = this.u32();
        return v >= 0x80000000 ? v - 0x100000000 : v;
    }

    f64() {
        this.need(8);
        const b = this.b, p = this.pos;
        this.pos = p + 8;
        return new DataView(b.buffer, b.byteOffset + p, 8).getFloat64(0, false);
    }

    skip(n) {
        this.need(n);
        this.pos += n;
    }

    latin1(n) {
        this.need(n);
        let s = "";
        for (let i = 0; i < n; i++) s += String.fromCharCode(this.b[this.pos + i]);
        this.pos += n;
        return s;
    }

    // u32 count of UTF-16 code units, then the units.
    unicode() {
        const n = this.u32();
        this.need(n * 2);
        const b = this.b;
        let s = "";
        for (let i = 0, p = this.pos; i < n; i++, p += 2) s += String.fromCharCode((b[p] << 8) | b[p + 1]);
        this.pos += n * 2;
        return s;
    }
}

function pad4(n) {
    return n + ((4 - (n % 4)) % 4);
}

// ---------------------------------------------------------------------------
// Bitmaps.

function checkSize(w, h) {
    if (!(w > 0) || !(h > 0) || w * h > MAX_PIXELS) {
        throw new Error("brush bitmap out of range (" + w + " x " + h + ")");
    }
}

// Decode one channel into 8-bit coverage. The reader stands on the first data
// byte; `end` is where the channel's data stops. A 16-bit sample keeps its high
// byte (the first one, big-endian).
function decodeBitmap(bytes, pos, end, w, h, depth, compression) {
    checkSize(w, h);
    const step = depth === 16 ? 2 : 1;
    const out = new Uint8Array(w * h);
    if (compression === 0) {
        const n = w * h * step;
        if (pos + n > end) throw endError();
        if (step === 1) {
            out.set(bytes.subarray(pos, pos + n));
        } else {
            for (let i = 0, s = pos; i < out.length; i++, s += 2) out[i] = bytes[s];
        }
        return out;
    }
    // PackBits: a u16 byte count per row, then the rows. A count byte c in
    // 0..127 copies the next c + 1 bytes, 129..255 (-127..-1) repeats the
    // next byte 257 - c times, 128 does nothing. A run that overshoots its
    // row is cut at the row's end; a row table that points past the data
    // means the file is cut short.
    if (pos + h * 2 > end) throw endError();
    let src = pos + h * 2;
    const rowBytes = w * step;
    for (let y = 0; y < h; y++) {
        const rowEnd = src + ((bytes[pos + 2 * y] << 8) | bytes[pos + 2 * y + 1]);
        if (rowEnd > end) throw endError();
        const base = y * w;
        let x = 0; // byte index inside the decoded row
        let s = src;
        while (s < rowEnd && x < rowBytes) {
            const c = bytes[s++];
            if (c === 128) continue;
            const literal = c < 128;
            if (!literal && s >= rowEnd) break;
            let n = literal ? Math.min(c + 1, rowEnd - s) : 257 - c;
            n = Math.min(n, rowBytes - x);
            if (step === 1) {
                if (literal) out.set(bytes.subarray(s, s + n), base + x);
                else out.fill(bytes[s], base + x, base + x + n);
            } else {
                // 16 bits: keep the high byte, the one at an even index.
                for (let k = x & 1; k < n; k += 2) out[base + ((x + k) >> 1)] = literal ? bytes[s + k] : bytes[s];
            }
            s += literal ? c + 1 : 1;
            x += n;
        }
        src = rowEnd;
    }
    return out;
}

// A bitmap header: rectangle (top, left, bottom, right as i32), u16 depth,
// u8 compression; the data runs to `end`. Returns null for a tip this reader
// leaves out (see below).
function readImage(r, end) {
    const top = r.i32(), left = r.i32(), bottom = r.i32(), right = r.i32();
    const depth = r.u16();
    const compression = r.u8();
    const w = right - left, h = bottom - top;
    // Only 8-bit tips are read. 16-bit tips (Photoshop stores them as 0..32768,
    // so their high byte would give at most half coverage) are left out without
    // a warning, as the reader this one replaces did.
    if (depth !== 8) return null;
    const data = decodeBitmap(r.b, r.pos, end, w, h, depth, compression);
    return { width: w, height: h, data };
}

// ---------------------------------------------------------------------------
// Versions 1 and 2.

function readFlat(bytes, version, count, result) {
    const r = new Reader(bytes, 4, bytes.length);
    for (let i = 0; i < count && r.pos < bytes.length; i++) {
        // A record starts with u16 type (1 or 2) and u32 body length. The
        // reader this one replaces also took a u16 length first and the u16
        // type after it, counted in that length (its test file is written so).
        // The two cannot be confused: such a length is never 1 or 2.
        let type, bodyEnd;
        const first = r.u16();
        if (first === 1 || first === 2) {
            type = first;
            const len = r.u32();
            bodyEnd = r.pos + len;
        } else {
            bodyEnd = r.pos + first;
            type = r.u16();
        }
        if (bodyEnd > bytes.length) throw endError();
        if (type === 1) {
            result.computed++;
        } else if (type === 2) {
            const b = new Reader(bytes, r.pos, bodyEnd);
            b.skip(4); // misc
            const spacing = b.u16();
            const name = version === 2 ? cleanName(b.unicode()) : "";
            b.skip(1); // anti-aliasing
            b.skip(8); // the bounds again, as u16
            const img = readImage(b, bodyEnd);
            if (img) result.brushes.push({
                width: img.width,
                height: img.height,
                data: img.data,
                spacing: spacing / 100,
                name,
                uuid: "",
            });
        }
        r.pos = bodyEnd;
    }
}

// ---------------------------------------------------------------------------
// Versions 6 and 10: the "samp" block.

function readSampEntry(bytes, pos, end, subversion) {
    const r = new Reader(bytes, pos, end);
    const uuid = r.latin1(r.u8());
    let img = null;
    let found = false;
    if (subversion === 1) {
        r.skip(10);
        img = readImage(r, end);
    } else {
        const after = r.pos;
        // Two u16, then a Virtual Memory Array List: u32 version, u32 length,
        // the rectangle, u32 channel count, the channels. Each channel is
        // u32 written flag, then (when set) u32 length and the array: u32
        // depth, rectangle, u16 depth, u8 compression, data. The first
        // written channel is the tip.
        r.skip(4 + 4 + 4 + 16);
        const channels = r.u32();
        for (let c = 0; c < channels && r.pos + 4 <= end; c++) {
            if (r.u32() === 0) continue;
            const len = r.u32();
            if (len === 0) continue;
            const chanEnd = Math.min(r.pos + len, end);
            r.skip(4);
            img = readImage(r, chanEnd);
            found = true;
            break;
        }
        if (!found) {
            // No channel list to walk: the tip sits where Photoshop puts it,
            // after 55 empty channel slots.
            r.pos = after + 264;
            img = readImage(r, end);
        }
    }
    if (!img) return null;
    return {
        width: img.width,
        height: img.height,
        data: img.data,
        spacing: 0,
        name: "",
        uuid,
    };
}

function readSamp(bytes, start, end, subversion, out) {
    let p = start;
    while (p + 4 <= end) {
        const len = new Reader(bytes, p, end).u32();
        const entryEnd = p + 4 + len;
        if (entryEnd > end) throw endError();
        const tip = readSampEntry(bytes, p + 4, entryEnd, subversion);
        if (tip) out.push(tip);
        p += 4 + pad4(len);
    }
}

// ---------------------------------------------------------------------------
// Descriptors (Adobe's "Descriptor structure").

// A class or key id: u32 length, then that many bytes, or 4 bytes when it is 0.
function readId(r) {
    const n = r.u32();
    return r.latin1(n === 0 ? 4 : n);
}

function readDescriptor(r) {
    const d = { name: r.unicode(), classId: readId(r), items: Object.create(null) };
    const n = r.u32();
    for (let i = 0; i < n; i++) {
        const key = readId(r);
        d.items[key] = readValue(r);
    }
    return d;
}

function readReference(r) {
    const n = r.u32();
    const parts = [];
    for (let i = 0; i < n; i++) {
        const kind = r.latin1(4);
        switch (kind) {
            case "prop":
                parts.push({ kind, name: r.unicode(), classId: readId(r), keyId: readId(r) });
                break;
            case "Clss":
                parts.push({ kind, name: r.unicode(), classId: readId(r) });
                break;
            case "Enmr":
                parts.push({ kind, name: r.unicode(), classId: readId(r), typeId: readId(r), value: readId(r) });
                break;
            case "rele":
                parts.push({ kind, name: r.unicode(), classId: readId(r), offset: r.i32() });
                break;
            case "Idnt":
            case "indx":
                parts.push({ kind, value: r.u32() });
                break;
            case "name":
                parts.push({ kind, name: r.unicode(), classId: readId(r), value: r.unicode() });
                break;
            default:
                throw new Error("descriptor reference " + kind);
        }
    }
    return parts;
}

function readValue(r) {
    const at = r.pos;
    const type = r.latin1(4);
    switch (type) {
        case "Objc":
        case "GlbO":
            return readDescriptor(r);
        case "VlLs": {
            const n = r.u32();
            const list = [];
            for (let i = 0; i < n; i++) list.push(readValue(r));
            return list;
        }
        case "obj ":
            return readReference(r);
        case "doub":
            return r.f64();
        case "UntF":
            return { unit: r.latin1(4), value: r.f64() };
        case "UnFl": {
            const unit = r.latin1(4);
            const n = r.u32();
            const values = [];
            for (let i = 0; i < n; i++) values.push(r.f64());
            return { unit, values };
        }
        case "TEXT":
            return r.unicode();
        case "enum":
            return { typeId: readId(r), value: readId(r) };
        case "long":
            return r.i32();
        case "comp": {
            const hi = r.i32();
            return hi * 0x100000000 + r.u32();
        }
        case "bool":
            return r.u8() !== 0;
        case "type":
        case "GlbC":
            return { name: r.unicode(), classId: readId(r) };
        case "alis":
        case "tdta":
        case "Pth ": {
            const n = r.u32();
            r.skip(n);
            return null;
        }
        default:
            throw new Error('descriptor type "' + type + '" at ' + at);
    }
}

// ---------------------------------------------------------------------------
// Versions 6 and 10: the "desc" block and its presets.

// Preset names are often resource strings ("$$$/Presets/Brushes/X=Name");
// the part after the first "=" is the name shown. Trailing NULs go.
function cleanName(s) {
    let t = typeof s === "string" ? s : "";
    if (t.startsWith("$$$/")) {
        const eq = t.indexOf("=");
        if (eq >= 0) t = t.slice(eq + 1);
    }
    return t.replace(/\u0000+$/, "");
}

function unitValue(v) {
    if (typeof v === "number") return v;
    if (v && typeof v.value === "number") return v.value;
    return undefined;
}

// What a sampled-brush descriptor says about its tip.
function brushFields(brush) {
    const it = brush.items;
    const f = {};
    const diameter = unitValue(it.Dmtr), angle = unitValue(it.Angl), roundness = unitValue(it.Rndn);
    const spacing = unitValue(it.Spcn);
    if (diameter !== undefined) f.diameter = diameter;
    if (angle !== undefined) f.angle = angle;
    if (roundness !== undefined) f.roundness = roundness;
    f.flipX = it.flipX === true;
    f.flipY = it.flipY === true;
    f.spacing = spacing !== undefined && spacing > 0 ? spacing / 100 : 0;
    return f;
}

// The UUID a tip descriptor names its bitmap by, or null.
function sampledId(brush) {
    const id = brush.items.sampledData;
    return typeof id === "string" ? cleanName(id) : null;
}

function isDescriptor(v) {
    return v && typeof v === "object" && v.items !== undefined;
}

// Read the presets: { count, computed, uses: [{ uuid, name, dual, fields }] }.
function readPresets(bytes, start, end) {
    const r = new Reader(bytes, start, end);
    const version = r.u32();
    if (version !== 16) throw new Error("descriptor version " + version);
    const root = readDescriptor(r);
    const list = Array.isArray(root.items.Brsh) ? root.items.Brsh : [];
    const res = { count: list.length, computed: 0, uses: [], readTo: r.pos - start };
    for (const preset of list) {
        if (!isDescriptor(preset)) continue;
        const name = cleanName(preset.items["Nm  "]);
        const brush = preset.items.Brsh;
        if (isDescriptor(brush)) {
            // A tip without a bitmap (computed, and the newer parametric
            // kinds) is counted and skipped.
            const uuid = sampledId(brush);
            if (uuid === null) res.computed++;
            else res.uses.push({ uuid, name, dual: false, fields: brushFields(brush) });
        }
        const dual = preset.items.dualBrush;
        if (isDescriptor(dual)) {
            const db = dual.items.Brsh;
            const uuid = isDescriptor(db) ? sampledId(db) : null;
            if (dual.items.useDualBrush === true && uuid !== null) {
                res.uses.push({ uuid, name, dual: true, fields: brushFields(db) });
            }
        }
    }
    return res;
}

// Name each tip after the first preset that uses it as its own tip, or else
// after the first preset that uses it as a dual brush.
function applyPresets(tips, presets) {
    const byUuid = new Map();
    for (const t of tips) if (!byUuid.has(t.uuid)) byUuid.set(t.uuid, t);
    const main = new Map(), dual = new Map(), count = new Map();
    for (const u of presets.uses) {
        if (!byUuid.has(u.uuid)) continue;
        if (!u.dual) {
            if (!main.has(u.uuid)) main.set(u.uuid, u);
            count.set(u.uuid, (count.get(u.uuid) || 0) + 1);
        } else if (!dual.has(u.uuid)) {
            dual.set(u.uuid, u);
        }
    }
    let unused = 0;
    for (const t of tips) {
        const m = main.get(t.uuid);
        const u = m || dual.get(t.uuid);
        if (!u) {
            unused++;
            continue;
        }
        t.name = m ? u.name : u.name + " (dual)";
        Object.assign(t, u.fields);
        const n = count.get(t.uuid) || 0;
        if (n > 1) t.presets = n;
    }
    return unused;
}

function readBlocks(bytes, subversion, result) {
    const tips = [];
    const descs = [];
    let sawSamp = false;
    let p = 4;
    while (p + 12 <= bytes.length) {
        const r = new Reader(bytes, p, bytes.length);
        if (r.latin1(4) !== "8BIM") break;
        const key = r.latin1(4);
        const len = r.u32();
        const start = p + 12;
        const end = Math.min(start + len, bytes.length);
        if (key === "samp") {
            sawSamp = true;
            if (start + len > bytes.length) throw endError();
            readSamp(bytes, start, end, subversion, tips);
        } else if (key === "desc") {
            descs.push([start, end, len]);
        }
        p = start + pad4(len);
    }
    if (!sawSamp) throw new Error("no sampled brushes in this file (it may hold only computed tips)");

    for (const [start, end, len] of descs) {
        let presets;
        try {
            presets = readPresets(bytes, start, end);
        } catch (e) {
            result.warnings.push("desc block not read: " + (e && e.message ? e.message : String(e)));
            continue;
        }
        if (presets.readTo < len) result.warnings.push("the desc block was read to byte " + presets.readTo + " of " + len);
        result.presets += presets.count;
        result.computed += presets.computed;
        const n = applyPresets(tips, presets);
        if (n > 0) result.warnings.push(`${n} bitmap${n === 1 ? "" : "s"} not referenced by any preset`);
    }
    result.brushes = tips;
}

// ---------------------------------------------------------------------------

/**
 * Read a Photoshop brush file.
 *
 * @param {ArrayBuffer} buffer the whole .abr file
 * @returns {{version: number, subversion: number, brushes: Array<object>,
 *   computed: number, presets: number, warnings: string[]}} the sampled tips
 *   in file order (each with width, height, data as 8-bit coverage, spacing,
 *   name, uuid, and for versions 6 and 10 what its preset says), the number of
 *   computed (round) tips skipped, the number of presets the file lists, and
 *   warnings about parts that could not be used.
 * @throws {Error} for an unknown version, a file cut short, a bitmap of an
 *   implausible size, or a file without any bitmap tip.
 */
export function readAbr(buffer) {
    const bytes = new Uint8Array(buffer);
    const head = new Reader(bytes, 0, bytes.length);
    const version = head.u16();
    const sub = head.u16();
    const result = { version, subversion: sub, brushes: [], computed: 0, presets: 0, warnings: [] };
    if (version === 1 || version === 2) {
        result.presets = sub;
        readFlat(bytes, version, sub, result);
    } else if ((version === 6 || version === 10) && (sub === 1 || sub === 2)) {
        readBlocks(bytes, sub, result);
    } else {
        throw new Error(".abr version " + version + "." + sub + " is not one this reader knows (1, 2, 6 and 10 are)");
    }
    if (result.brushes.length === 0) {
        throw new Error(result.computed > 0
            ? "only computed (round) tips in this file, " + result.computed + " of them; the editor's own round dab covers those"
            : "no bitmap tips in this file");
    }
    return result;
}

/**
 * Draw a tip into a canvas: black, with the tip's coverage as alpha.
 *
 * @param {{width: number, height: number, data: Uint8Array}} tip a tip from readAbr
 * @param {(w: number, h: number) => (HTMLCanvasElement|OffscreenCanvas)} make
 *   returns a canvas of the given size
 * @returns {HTMLCanvasElement|OffscreenCanvas} the canvas from `make`
 */
export function tipCanvas(tip, make) {
    const canvas = make(tip.width, tip.height);
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(tip.width, tip.height);
    const px = img.data, src = tip.data;
    for (let i = 0, j = 3; i < src.length; i++, j += 4) px[j] = src[i];
    ctx.putImageData(img, 0, 0);
    return canvas;
}
