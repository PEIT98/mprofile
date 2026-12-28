//! Windows PDF renderer and GDI spooler. All handles live on one worker thread.
use std::mem::size_of;
use windows::{
    core::{w, PCWSTR, PWSTR},
    Data::Pdf::{PdfDocument, PdfPageRenderOptions},
    Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream},
    Win32::{
        Graphics::{Gdi::*, Printing::GetDefaultPrinterW},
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

fn default_printer() -> Result<(Printer, String), String> {
    let mut len = 0;
    unsafe { let _ = GetDefaultPrinterW(None, &mut len); }
    if !(2..=32768).contains(&len) { return Err("请先设置 Windows 默认打印机".into()); }
    let mut buffer = vec![0u16; len as usize];
    if !unsafe { GetDefaultPrinterW(Some(PWSTR(buffer.as_mut_ptr())), &mut len) }.as_bool() {
        return Err("读取默认打印机失败".into());
    }
    let end = buffer.iter().position(|&v| v == 0).ok_or("打印机名称无效")?;
    let name = String::from_utf16_lossy(&buffer[..end]);
    if matches!(name.as_str(), "Microsoft Print to PDF" | "Microsoft XPS Document Writer") {
        return Err("当前默认打印机为虚拟文件打印机，请改选面单打印机".into());
    }
    let dc = unsafe { CreateDCW(w!("WINSPOOL"), PCWSTR(buffer.as_ptr()), PCWSTR::null(), None) };
    if dc.is_invalid() { return Err("无法连接默认打印机".into()); }
    Ok((Printer(dc), name))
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

fn send_pages(dc: HDC, doc: &PdfDocument, count: u32, caps: [i32; 4]) -> Result<(), String> {
    for index in 0..count {
        let page = raster(doc, index, caps).map_err(|e| format!("面单第 {} 页渲染失败：{e}", index + 1))?;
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

pub fn print(bytes: &[u8]) -> Result<String, String> {
    let _apartment = Apartment::start()?;
    let (printer, name) = default_printer()?;
    let doc = document(bytes).map_err(|_| "无法打开 PDF 面单")?;
    let count = doc.PageCount().map_err(|_| "无法读取面单页数")?;
    if !(1..=20).contains(&count) { return Err("单个包裹的 PDF 页数异常".into()); }
    let dc = printer.0;
    let caps = [HORZRES, VERTRES, LOGPIXELSX, LOGPIXELSY].map(|key| unsafe { GetDeviceCaps(Some(dc), key) });
    if caps.iter().any(|v| *v <= 0) { return Err("请检查打印机纸张和分辨率".into()); }
    let job = DOCINFOW { cbSize: size_of::<DOCINFOW>() as i32, lpszDocName: w!("mprofile 面单"), ..Default::default() };
    if unsafe { StartDocW(dc, &job) } <= 0 { return Err("无法创建打印任务".into()); }
    if let Err(error) = send_pages(dc, &doc, count, caps) {
        unsafe { AbortDoc(dc); }
        return Err(error);
    }
    if unsafe { EndDoc(dc) } <= 0 { return Err("未确认提交结果，请先检查打印队列".into()); }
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
