//! Windows PDF renderer and GDI spooler. All handles live on one worker thread.
use std::{mem::size_of, sync::atomic::{AtomicUsize, Ordering}, time::Instant};
use windows::{
    core::{w, PCWSTR, PWSTR},
    Data::Pdf::{PdfDocument, PdfPageRenderOptions},
    Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream},
    Win32::{
        Graphics::{Gdi::*, Printing::{EnumPrintersW, GetDefaultPrinterW, PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL, PRINTER_INFO_4W}},
        Storage::Xps::{AbortDoc, EndDoc, EndPage, StartDocW, StartPage, DOCINFOW},
        System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
    },
};

struct Apartment;
impl Apartment {
    fn start() -> Result<Self, String> {
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|_| "无法初始化 Windows PDF 服务")?;
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) { unsafe { RoUninitialize() } }
}

struct Printer(HDC);
impl Drop for Printer {
    fn drop(&mut self) { unsafe { let _ = DeleteDC(self.0); } }
}

fn default_name() -> Result<String, String> {
    let mut len = 0;
    unsafe { let _ = GetDefaultPrinterW(None, &mut len); }
    if !(2..=32768).contains(&len) { return Err("请先设置 Windows 默认打印机".into()); }
    let mut buffer = vec![0u16; len as usize];
    if !unsafe { GetDefaultPrinterW(Some(PWSTR(buffer.as_mut_ptr())), &mut len) }.as_bool() {
        return Err("读取默认打印机失败".into());
    }
    let end = buffer.iter().position(|&v| v == 0).ok_or("打印机名称无效")?;
    String::from_utf16(&buffer[..end]).map_err(|_| "打印机名称无效".into())
}

fn file_printer(name: &str) -> bool {
    ["Microsoft Print to PDF", "Microsoft XPS Document Writer", "Fax", "OneNote (Desktop)", "OneNote for Windows 10"]
        .iter().any(|v| name.eq_ignore_ascii_case(v))
}

// Level 4 enumerates installed local queues and connected network printers without
// querying every remote driver. Windows puts the names in the same allocation.
fn installed() -> Result<Vec<String>, String> {
    let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
    let mut needed = 0;
    let mut count = 0;
    let query = unsafe { EnumPrintersW(flags, PCWSTR::null(), 4, None, &mut needed, &mut count) };
    if needed == 0 {
        return query.map(|_| Vec::new()).map_err(|_| "无法读取打印机列表，请检查 Windows 打印服务".to_string());
    }
    if needed > 16 * 1024 * 1024 { return Err("打印机列表数据异常".into()); }
    // Allocate pointer-aligned storage for PRINTER_INFO_4W and UTF-16 strings.
    let bytes = needed as usize;
    let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
    let buffer = unsafe { std::slice::from_raw_parts_mut(storage.as_mut_ptr().cast::<u8>(), bytes) };
    unsafe { EnumPrintersW(flags, PCWSTR::null(), 4, Some(buffer), &mut needed, &mut count) }
        .map_err(|_| "读取打印机失败，请刷新列表")?;
    if count as usize > bytes / size_of::<PRINTER_INFO_4W>() { return Err("打印机列表数据异常".into()); }
    let entries = unsafe {
        std::slice::from_raw_parts(storage.as_ptr().cast::<PRINTER_INFO_4W>(), count as usize)
    };
    let mut names = Vec::new();
    for entry in entries {
        let ptr = entry.pPrinterName.0;
        let start = ptr as usize;
        let end = storage.as_ptr() as usize + bytes;
        if start < storage.as_ptr() as usize || start >= end || start % 2 != 0 { continue; }
        let units = unsafe { std::slice::from_raw_parts(ptr, (end - start) / 2) };
        let Some(n) = units.iter().position(|&v| v == 0) else { continue; };
        if let Ok(name) = String::from_utf16(&units[..n]) {
            if !name.trim().is_empty() && !file_printer(&name) { names.push(name); }
        }
    }
    names.sort();
    names.dedup();
    Ok(names)
}

pub(super) fn list() -> Result<super::PrinterList, String> {
    Ok(super::PrinterList { names: installed()?, default_name: default_name().ok() })
}

fn selected_name(requested: &str, available: &[String]) -> Result<String, String> {
    if requested.trim().is_empty() || requested.contains('\0') || file_printer(requested) {
        return Err("请选择实体面单打印机".into());
    }
    available.iter().find(|name| name.as_str() == requested).cloned()
        .ok_or_else(|| format!("未找到打印机「{requested}」，请在设置中重新选择"))
}

fn open_printer(requested: Option<&str>) -> Result<(Printer, String), String> {
    let name = match requested {
        Some(value) => selected_name(value, &installed()?)?,
        None => default_name()?,
    };
    if file_printer(&name) || name.trim().is_empty() {
        return Err("请在设置中选择实体面单打印机".into());
    }
    let buffer: Vec<u16> = name.encode_utf16().chain(std::iter::once(0)).collect();
    let dc = unsafe { CreateDCW(w!("WINSPOOL"), PCWSTR(buffer.as_ptr()), PCWSTR::null(), None) };
    if dc.is_invalid() { return Err(format!("无法连接打印机「{name}」，请检查设备或设置")); }
    Ok((Printer(dc), name))
}

// Read only the driver's paper settings. No StartDoc, page or spool job.
pub(super) fn paper(requested: Option<&str>) -> Result<String, String> {
    let (printer, name) = open_printer(requested)?;
    let [w, h, x, y] = [PHYSICALWIDTH, PHYSICALHEIGHT, LOGPIXELSX, LOGPIXELSY]
        .map(|key| unsafe { GetDeviceCaps(Some(printer.0), key) });
    if [w, h, x, y].iter().any(|n| *n <= 0) { return Err("无法读取驱动纸张设置".into()); }
    Ok(format!("{name} · {:.1} × {:.1} mm · {x} × {y} dpi", w as f64 * 25.4 / x as f64, h as f64 * 25.4 / y as f64))
}

pub(super) fn check_selection() -> bool {
    let names = vec!["面单机 1".to_string(), "面单机 2".to_string()];
    selected_name("面单机 2", &names).as_deref() == Ok("面单机 2")
        && selected_name("不存在", &names).is_err()
        && selected_name("", &names).is_err()
        && selected_name("面单机 1\0", &names).is_err()
        && selected_name("Microsoft Print to PDF", &["Microsoft Print to PDF".into()]).is_err()
}

const MAX_PIXELS: u64 = 32_000_000;
type RenderResult<T> = Result<T, Box<dyn std::error::Error>>;

struct Raster {
    source_width: i32,
    source_height: i32,
    print_width: i32,
    print_height: i32,
    pixels: Vec<u8>,
}

impl Raster {
    // WinRT can round the rendered size differently from the requested size.
    // The DIB stride must follow the decoded image, not the printer rectangle.
    fn from_rgba(width: u32, height: u32, rgba: &[u8], print_width: i32, print_height: i32) -> RenderResult<Self> {
        let area = u64::from(width) * u64::from(height);
        if area == 0 || area > MAX_PIXELS || rgba.len() as u64 != area * 4 {
            return Err(format!("面单图像数据无效（{width}×{height}，{} 字节）", rgba.len()).into());
        }
        let mut pixels = rgba.to_vec();
        for px in pixels.chunks_exact_mut(4) { px.swap(0, 2); }
        Ok(Self {
            source_width: width as i32,
            source_height: height as i32,
            print_width,
            print_height,
            pixels,
        })
    }

    fn bitmap_info(&self) -> BITMAPINFO {
        let mut info = BITMAPINFO::default();
        info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = self.source_width;
        info.bmiHeader.biHeight = -self.source_height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB.0;
        info
    }
}

fn document(bytes: &[u8]) -> RenderResult<PdfDocument> {
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(bytes)?;
    if writer.StoreAsync()?.get()? as usize != bytes.len() { return Err("PDF 数据不完整".into()); }
    writer.DetachStream()?;
    stream.Seek(0)?;
    Ok(PdfDocument::LoadFromStreamAsync(&stream)?.get()?)
}

// Page size is expressed in 96-DPI logical units. Never enlarge the label
// beyond its original physical dimensions or crop the printable margins.
fn raster(doc: &PdfDocument, index: u32, caps: [i32; 4]) -> RenderResult<Raster> {
    let [max_w, max_h, dpi_x, dpi_y] = caps;
    let page = doc.GetPage(index)?;
    let size = page.Size()?;
    let w = f64::from(size.Width) * f64::from(dpi_x) / 96.0;
    let h = f64::from(size.Height) * f64::from(dpi_y) / 96.0;
    if !w.is_finite() || !h.is_finite() || w < 1.0 || h < 1.0 { return Err("PDF 页面尺寸无效".into()); }
    let scale = (f64::from(max_w) / w).min(f64::from(max_h) / h).min(1.0);
    let width = (w * scale).round() as i32;
    let height = (h * scale).round() as i32;
    if width < 1 || height < 1 || width as u64 * height as u64 > MAX_PIXELS {
        return Err("面单分辨率超出范围，请检查打印首选项".into());
    }
    let output = InMemoryRandomAccessStream::new()?;
    let options = PdfPageRenderOptions::new()?;
    options.SetDestinationWidth(width as u32)?;
    options.SetDestinationHeight(height as u32)?;
    page.RenderWithOptionsToStreamAsync(&output, &options)?.get()?;
    page.Close()?;
    let count = output.Size()?;
    if count == 0 || count > 64 * 1024 * 1024 { return Err("面单图像大小异常".into()); }
    output.Seek(0)?;
    let reader = DataReader::CreateDataReader(&output)?;
    if reader.LoadAsync(count as u32)?.get()? != count as u32 { return Err("读取面单失败".into()); }
    let mut png = vec![0; count as usize];
    reader.ReadBytes(&mut png)?;
    let image = tauri::image::Image::from_bytes(&png)?;
    Raster::from_rgba(image.width(), image.height(), image.rgba(), width, height)
}

fn send_pages(dc: HDC, doc: &PdfDocument, count: u32, caps: [i32; 4], first: Raster, deadline: Instant) -> Result<(), String> {
    let mut first = Some(first);
    for index in 0..count {
        let page = match first.take() {
            Some(page) => page,
            None => raster(doc, index, caps).map_err(|e| format!("面单第 {} 页渲染失败：{e}", index + 1))?,
        };
        if Instant::now() >= deadline { return Err("打印超时，请检查队列".into()); }
        let info = page.bitmap_info();
        unsafe {
            if StartPage(dc) <= 0 { return Err("打印机无法开始新页".into()); }
            let lines = StretchDIBits(
                dc, (caps[0] - page.print_width) / 2, (caps[1] - page.print_height) / 2,
                page.print_width, page.print_height,
                0, 0, page.source_width, page.source_height,
                Some(page.pixels.as_ptr().cast()), &info, DIB_RGB_COLORS, SRCCOPY,
            );
            if lines <= 0 || EndPage(dc) <= 0 { return Err("提交面单失败，请检查打印队列".into()); }
        }
    }
    Ok(())
}

pub fn print(bytes: &[u8], requested: Option<&str>, deadline: Instant, stage: &AtomicUsize) -> Result<String, String> {
    let _apartment = Apartment::start()?;
    let (printer, name) = open_printer(requested)?;
    stage.store(1, Ordering::Release);
    let doc = document(bytes).map_err(|_| "无法打开 PDF 面单")?;
    let count = doc.PageCount().map_err(|_| "无法读取面单页数")?;
    if !(1..=20).contains(&count) { return Err("单个包裹的 PDF 页数异常".into()); }
    let dc = printer.0;
    let caps = [HORZRES, VERTRES, LOGPIXELSX, LOGPIXELSY].map(|key| unsafe { GetDeviceCaps(Some(dc), key) });
    if caps.iter().any(|v| *v <= 0) { return Err("请检查打印机纸张和分辨率".into()); }
    // Warm up the PDF renderer before creating any spooler job. Keep only
    // one raster in memory at a time even for a multiple-page document.
    let first = raster(&doc, 0, caps).map_err(|e| format!("面单首页渲染失败：{e}"))?;
    if Instant::now() >= deadline { return Err("渲染超时，未创建打印任务".into()); }
    stage.store(2, Ordering::Release);
    let job = DOCINFOW { cbSize: size_of::<DOCINFOW>() as i32, lpszDocName: w!("mprofile 面单"), ..Default::default() };
    if unsafe { StartDocW(dc, &job) } <= 0 { return Err("无法创建打印任务".into()); }
    stage.store(3, Ordering::Release);
    if let Err(error) = send_pages(dc, &doc, count, caps, first, deadline) {
        unsafe { AbortDoc(dc); }
        return Err(error);
    }
    stage.store(4, Ordering::Release);
    if unsafe { EndDoc(dc) } <= 0 { return Err("未确认提交结果，请先检查打印队列".into()); }
    stage.store(5, Ordering::Release);
    Ok(name)
}

// Offline release check. No printer handle, network request or customer data.
pub(super) fn check_renderer() -> bool {
    let Ok(_apartment) = Apartment::start() else { return false; };
    let pdf = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 144] /Resources << >> /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length 26 >>\nstream\n0 0 0 rg 10 10 30 40 re f\nendstream\nendobj\nxref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000218 00000 n \ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n293\n%%EOF\n";
    let Ok(doc) = document(pdf) else { return false; };
    let Ok(page) = raster(&doc, 0, [800, 800, 200, 200]) else { return false; };
    if page.print_width != 200 || page.print_height != 400 || !page.pixels.chunks_exact(4).any(|p| p[0] < 32) {
        return false;
    }
    // Exercise an odd printable height at thermal printer resolution.
    let Ok(scaled) = raster(&doc, 0, [800, 399, 203, 203]) else { return false; };
    if scaled.print_height != 399 || !(199..=200).contains(&scaled.print_width) { return false; }

    // Force a mismatch even on machines where WinRT returns exact dimensions.
    let rgba = vec![255; 199 * 401 * 4];
    let Ok(rounded) = Raster::from_rgba(199, 401, &rgba, 200, 400) else { return false; };
    let header = rounded.bitmap_info().bmiHeader;
    header.biWidth == 199 && header.biHeight == -401
        && rounded.print_width == 200 && rounded.print_height == 400
        && Raster::from_rgba(199, 401, &rgba[4..], 200, 400).is_err()
        && Raster::from_rgba(0, 401, &[], 200, 400).is_err()
}
