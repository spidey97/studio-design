//! GIF89a writer + LZW — a byte-for-byte port of gifenc's GIFEncoder / lzwEncode (after Kevin Weiner, Johan
//! Nordberg, Matt DesLauriers and the original `compress` authors).

const BITS: u32 = 12;
const HSIZE: usize = 5003;
const MASKS: [u32; 17] = [0x0000, 0x0001, 0x0003, 0x0007, 0x000f, 0x001f, 0x003f, 0x007f, 0x00ff, 0x01ff, 0x03ff, 0x07ff, 0x0fff, 0x1fff, 0x3fff, 0x7fff, 0xffff];

pub struct Frame<'a> {
    pub index: &'a [u8],
    pub width: u32,
    pub height: u32,
    pub palette: Option<&'a [[u8; 4]]>,
    pub delay_ms: f64,
    pub transparent: bool,
    pub transparent_index: i32,
    pub repeat: i32,
    pub dispose: i32,
}

pub struct Encoder {
    pub out: Vec<u8>,
    has_init: bool,
    htab: Vec<i32>,
    codetab: Vec<i32>,
}

fn color_table_size(len: usize) -> u32 {
    let mut k = 0u32;
    while (1usize << k) < len { k += 1; }
    k.max(1)
}

impl Encoder {
    pub fn new() -> Self {
        Encoder { out: Vec::with_capacity(1 << 16), has_init: false, htab: vec![-1; HSIZE], codetab: vec![0; HSIZE] }
    }
    fn u16(&mut self, v: u32) {
        self.out.push((v & 0xff) as u8);
        self.out.push(((v >> 8) & 0xff) as u8);
    }
    fn color_table(&mut self, pal: &[[u8; 4]]) {
        let n = 1usize << color_table_size(pal.len());
        for i in 0..n {
            let c = if i < pal.len() { pal[i] } else { [0, 0, 0, 0] };
            self.out.extend_from_slice(&c[..3]);
        }
    }
    pub fn finish(&mut self) {
        self.out.push(0x3b);
    }
    pub fn write_frame(&mut self, f: &Frame) -> bool {
        let first = !self.has_init;
        if first {
            self.out.extend_from_slice(b"GIF89a");
            self.has_init = true;
        }
        let (w, h) = (f.width, f.height);
        if first {
            let pal = match f.palette { Some(p) => p, None => return false };
            self.u16(w);
            self.u16(h);
            let fields = (1u32 << 7) | (7 << 4) | (color_table_size(pal.len()) - 1);
            self.out.extend_from_slice(&[fields as u8, 0, 0]);
            self.color_table(pal);
            if f.repeat >= 0 {
                self.out.extend_from_slice(&[0x21, 0xff, 11]);
                self.out.extend_from_slice(b"NETSCAPE2.0");
                self.out.extend_from_slice(&[3, 1]);
                self.u16(f.repeat as u32);
                self.out.push(0);
            }
        }
        // graphic control extension
        let delay = crate::quant::js_round(f.delay_ms / 10.0) as i64 as u32;
        let (mut transparent, mut tidx) = (f.transparent, f.transparent_index);
        if tidx < 0 { tidx = 0; transparent = false; }
        let (transp, mut disp) = if transparent { (1u32, 2u32) } else { (0, 0) };
        if f.dispose >= 0 { disp = (f.dispose as u32) & 7; }
        self.out.extend_from_slice(&[0x21, 0xf9, 4, ((disp << 2) | transp) as u8]);
        self.u16(delay);
        self.out.push(tidx as u8);
        self.out.push(0);
        // image descriptor
        let local = if first { None } else { f.palette };
        self.out.push(0x2c);
        self.u16(0);
        self.u16(0);
        self.u16(w);
        self.u16(h);
        match local {
            Some(p) => { let s = color_table_size(p.len()) - 1; self.out.push((0x80 | s) as u8); self.color_table(p); }
            None => self.out.push(0),
        }
        self.lzw(f.index);
        true
    }

    fn lzw(&mut self, pixels: &[u8]) {
        let init_code_size = 8u32; // colorDepth 8, max(2, 8)
        self.codetab.iter_mut().for_each(|v| *v = 0);
        self.htab.iter_mut().for_each(|v| *v = -1);
        let mut st = Lzw { out: &mut self.out, accum: [0u8; 256], a_count: 0, cur_accum: 0, cur_bits: 0, n_bits: init_code_size + 1, maxcode: (1 << (init_code_size + 1)) - 1, clear_flg: false, free_ent: 0, g_init_bits: init_code_size + 1, eof_code: 0 };
        let clear_code = 1u32 << init_code_size;
        st.eof_code = clear_code + 1;
        st.free_ent = clear_code + 2;
        let hshift = 4u32; // for HSIZE 5003
        st.out.push(init_code_size as u8);
        st.output(clear_code);
        if pixels.is_empty() { st.output(st.eof_code); st.out.push(0); return; }
        let mut ent = pixels[0] as i32;
        let htab = &mut self.htab;
        let codetab = &mut self.codetab;
        'px: for &cb in &pixels[1..] {
            let c = cb as i32;
            let fcode = (c << BITS) + ent;
            let mut i = ((c << hshift) ^ ent) as isize;
            if htab[i as usize] == fcode { ent = codetab[i as usize]; continue 'px; }
            let disp = if i == 0 { 1 } else { HSIZE as isize - i };
            while htab[i as usize] >= 0 {
                i -= disp;
                if i < 0 { i += HSIZE as isize; }
                if htab[i as usize] == fcode { ent = codetab[i as usize]; continue 'px; }
            }
            st.output(ent as u32);
            ent = c;
            if st.free_ent < (1 << BITS) {
                codetab[i as usize] = st.free_ent as i32;
                st.free_ent += 1;
                htab[i as usize] = fcode;
            } else {
                htab.iter_mut().for_each(|v| *v = -1);
                st.free_ent = clear_code + 2;
                st.clear_flg = true;
                st.output(clear_code);
            }
        }
        st.output(ent as u32);
        st.output(st.eof_code);
        st.out.push(0);
    }
}

struct Lzw<'a> {
    out: &'a mut Vec<u8>,
    accum: [u8; 256],
    a_count: usize,
    cur_accum: u32,
    cur_bits: u32,
    n_bits: u32,
    maxcode: u32,
    clear_flg: bool,
    free_ent: u32,
    g_init_bits: u32,
    eof_code: u32,
}

impl<'a> Lzw<'a> {
    fn flush_char(&mut self) {
        self.accum[self.a_count] = (self.cur_accum & 0xff) as u8;
        self.a_count += 1;
        if self.a_count >= 254 { self.flush_packet(); }
    }
    fn flush_packet(&mut self) {
        self.out.push(self.a_count as u8);
        self.out.extend_from_slice(&self.accum[..self.a_count]);
        self.a_count = 0;
    }
    fn output(&mut self, code: u32) {
        self.cur_accum &= MASKS[self.cur_bits as usize];
        if self.cur_bits > 0 { self.cur_accum |= code << self.cur_bits; } else { self.cur_accum = code; }
        self.cur_bits += self.n_bits;
        while self.cur_bits >= 8 {
            self.flush_char();
            self.cur_accum >>= 8;
            self.cur_bits -= 8;
        }
        if self.free_ent > self.maxcode || self.clear_flg {
            if self.clear_flg {
                self.n_bits = self.g_init_bits;
                self.maxcode = (1 << self.n_bits) - 1;
                self.clear_flg = false;
            } else {
                self.n_bits += 1;
                self.maxcode = if self.n_bits == BITS { 1 << self.n_bits } else { (1 << self.n_bits) - 1 };
            }
        }
        if code == self.eof_code {
            while self.cur_bits > 0 {
                self.flush_char();
                self.cur_accum >>= 8;
                self.cur_bits = self.cur_bits.saturating_sub(8);
            }
            if self.a_count > 0 { self.flush_packet(); }
        }
    }
}
