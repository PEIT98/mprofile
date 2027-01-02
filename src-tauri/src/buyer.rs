// One procurement login, hosted in a selected store's existing WebView2 data
// directory. No session secret is returned to the React app or stored in settings.
use std::{path::PathBuf, sync::{mpsc, Mutex}, time::Duration};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    webview::{Cookie, PageLoadEvent}, WindowEvent};

const HOME: &str = "https://work.1688.com/home/buyer.htm";
const NAMES: [&str; 7] = ["cookie2", "cookie17", "_tb_token_", "_csrf_token", "t", "_m_h5_tk_enc", "_m_h5_tk"];
static OPERATIONS: Mutex<()> = Mutex::new(());

#[derive(serde::Serialize)]
pub struct Report {
    state: &'static str,
    found: usize,
    count: usize,
    missing: Vec<&'static str>,
}

fn site(domain: &str) -> bool {
    let name = domain.trim_start_matches('.').to_ascii_lowercase();
    name == "1688.com" || name.ends_with(".1688.com")
}

fn cookies(view: &WebviewWindow) -> Result<Vec<Cookie<'static>>, String> {
    let all = view.cookies().map_err(|_| "无法检查子环境 Cookie")?;
    Ok(all.into_iter().filter(|c| c.domain().is_some_and(site)).collect())
}

fn snapshot(view: &WebviewWindow, state: &'static str) -> Result<Report, String> {
    let list = cookies(view)?;
    let missing: Vec<_> = NAMES.into_iter().filter(|name| !list.iter()
        .any(|c| c.name() == *name && !c.value().is_empty())).collect();
    Ok(Report { state, count: list.len(), found: NAMES.len()-missing.len(), missing })
}

#[cfg(windows)]
fn remove_site_cookies(view:&WebviewWindow) -> Result<(),String> {
    use windows::core::{Interface,HSTRING};
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2;
    // The Rust cookie type normalizes leading dots. Delete the exact host and
    // domain variants so a shared .1688.com cookie cannot be left behind.
    let keys:Vec<_>=cookies(view)?.iter().map(|c| (
        c.name().to_owned(),c.domain().unwrap_or("").trim_start_matches('.').to_owned(),c.path().unwrap_or("/").to_owned()
    )).collect();
    let (tx,rx)=mpsc::channel();
    view.with_webview(move |webview|{
        let remove=|| -> windows::core::Result<()> {
            unsafe {
                let core=webview.controller().CoreWebView2()?.cast::<ICoreWebView2_2>()?;
                let manager=core.CookieManager()?;
                for (name,domain,path) in &keys {
                    for host in [domain.clone(),format!(".{domain}")] {
                        manager.DeleteCookiesWithDomainAndPath(&HSTRING::from(name.as_str()),
                            &HSTRING::from(host.as_str()),&HSTRING::from(path.as_str()))?;
                    }
                }
            }
            Ok(())
        };
        let _=tx.send(remove().is_ok());
    }).map_err(|_|"无法访问 WebView2")?;
    if rx.recv_timeout(Duration::from_secs(8))!=Ok(true) {return Err("清理未确认，请检查 Cookie".into());}
    Ok(())
}

#[cfg(not(windows))]
fn remove_site_cookies(view:&WebviewWindow) -> Result<(),String> {
    for cookie in cookies(view)? {view.delete_cookie(cookie).map_err(|_|"清理未确认")?;}
    Ok(())
}

fn clear(view: &WebviewWindow) -> Result<Report,String> {
    remove_site_cookies(view)?;
    let result = snapshot(view, "cleared")?;
    if result.count > 0 { return Err(format!("仍有 {} 个 1688 Cookie，请关闭该环境里的 1688 网页后重试", result.count)); }
    Ok(result)
}

struct Temporary(WebviewWindow);
impl Drop for Temporary {
    fn drop(&mut self) { let _ = self.0.destroy(); }
}

fn blank(app: &AppHandle, dir: PathBuf) -> Result<Temporary,String> {
    let url = Url::parse("about:blank").map_err(|_| "空白页地址无效")?;
    WebviewWindowBuilder::new(app, "buyer-storage", WebviewUrl::External(url))
        .data_directory(dir).visible(false).focused(false).skip_taskbar(true)
        .build().map(Temporary).map_err(|_| "无法访问所选环境，请稍后再试".into())
}

// An isolated, short-lived view lets the workbench renew its own session.
// Check a completed page, not just the existence of a token. No remote IPC
// capability is granted. Only a fixed verdict is read from this hidden view.
fn probe(app:&AppHandle, dir:PathBuf, attempt:u8) -> Result<Report,String> {
    let (send,receive)=mpsc::channel();
    let loaded=send.clone();
    let target=Url::parse(HOME).map_err(|_| "工作台地址无效")?;
    let hidden=Temporary(WebviewWindowBuilder::new(app, format!("buyer-probe-{attempt}"), WebviewUrl::External(target))
        .data_directory(dir).visible(false).focused(false).skip_taskbar(true)
        .on_navigation(|url| url.scheme()=="https" || url.as_str()=="about:blank")
        .on_page_load(move |view, event| {
            if !matches!(event.event(),PageLoadEvent::Finished) {return;}
            let host=event.url().host_str().unwrap_or_default();
            if matches!(host,"login.1688.com"|"login.taobao.com"|"login.alibaba.com") {
                let _=loaded.send("offline");
            } else if host=="work.1688.com" {
                let _=view.eval(include_str!("buyer_check.js"));
            }
        })
        .on_document_title_changed(move |_, title| {
            let state=match title.as_str() {
                "mprofile:buyer:in"=>"online", "mprofile:buyer:out"=>"offline",
                "mprofile:buyer:unknown"=>"unknown", _=>return,
            };
            let _=send.send(state);
        })
        .build().map_err(|_| "无法加载 1688 工作台")?);
    let mut state=receive.recv_timeout(Duration::from_secs(18)).unwrap_or("unknown");
    if state=="online" && !hidden.0.url().is_ok_and(|u| u.origin().ascii_serialization()=="https://work.1688.com") {
        state="unknown";
    }
    let mut report=snapshot(&hidden.0,state)?;
    if report.state=="online" && report.missing.contains(&"cookie2") {report.state="unknown";}
    Ok(report)
}

fn operate(app:AppHandle, browser:String, profile_id:String, action:String, link:Option<String>, recover:bool) -> Result<Option<Report>,String> {
    let _lock=OPERATIONS.try_lock().map_err(|_| "正在处理 1688 环境，请稍后再试")?;
    let (key,host)=crate::dianxiaomi::identity(&browser,&profile_id)?;
    let dir=app.path().app_local_data_dir().map_err(|_|"无法访问配置目录")?.join("dianxiaomi").join(&host);
    std::fs::create_dir_all(&dir).map_err(|_|"无法创建子环境目录")?;
    let label=format!("buyer-{host}");
    let current=app.get_webview_window(&label);
    match action.as_str() {
        "open"=>{
            let url=Url::parse(link.as_deref().unwrap_or(HOME)).map_err(|_|"来源地址无效")?;
            if url.scheme()!="https" || !url.host_str().is_some_and(site) || !url.username().is_empty()
                || url.password().is_some() || url.port().is_some() {return Err("仅支持打开 1688 HTTPS 页面".into());}
            let view=if let Some(view)=current {
                if link.is_some() {view.navigate(url).map_err(|_|"无法打开来源")?;}
                view
            } else {
                let notify=app.clone();
                let page_key=key.clone();
                let view=WebviewWindowBuilder::new(&app,&label,WebviewUrl::External(url))
                    .data_directory(dir).title("1688 · 采购").inner_size(1100.,760.).center()
                    .on_navigation(|url| url.scheme()=="https" || url.as_str()=="about:blank")
                    .on_page_load(move |_,event| {
                        if matches!(event.event(),PageLoadEvent::Finished) && event.url().host_str()==Some("work.1688.com") {
                            let _=notify.emit_to("main","buyer-visited",&page_key);
                        }
                    }).build().map_err(|_|"无法打开 1688，请稍后重试")?;
                let notify=app.clone();
                view.on_window_event(move |event| {
                    if matches!(event, WindowEvent::Destroyed) {let _=notify.emit_to("main","buyer-visited",&key);}
                });
                view
            };
            view.show().map_err(|_|"无法显示 1688")?;
            let _=view.unminimize();
            let _=view.set_focus();
            Ok(None)
        }
        "close"=>{
            if let Some(view)=current {view.destroy().map_err(|_|"无法关闭 1688")?;}
            Ok(None)
        }
        "clear"|"status"=>{
            if action=="clear" && current.is_some() {return Err("请先关闭 1688 采购窗口，再清除 Cookie".into());}
            let inspect=|view:&WebviewWindow| if action=="clear" {clear(view)} else {snapshot(view,"unchecked")};
            if let Some(view)=current.or_else(||app.get_webview_window(&host)) {return inspect(&view).map(Some);}
            let temp=blank(&app,dir)?;
            inspect(&temp.0).map(Some)
        }
        "check"=>{
            let first=probe(&app,dir.clone(),0)?;
            if recover && first.state=="offline" && current.is_none() {
                std::thread::sleep(Duration::from_millis(900));
                return probe(&app,dir,1).map(Some);
            }
            Ok(Some(first))
        }
        _=>Err("无效的 1688 操作".into()),
    }
}

#[tauri::command]
pub async fn buyer_session(window:WebviewWindow, app:AppHandle, browser:String, profile_id:String,
    action:String, link:Option<String>, recover:bool) -> Result<Option<Report>,String> {
    if window.label()!="main" {return Err("仅限主窗口管理采购环境".into());}
    // WebView2 cookie APIs must never block the window event loop.
    let worker=tauri::async_runtime::spawn_blocking(move ||operate(app,browser,profile_id,action,link,recover));
    tokio::time::timeout(Duration::from_secs(48),worker).await.map_err(|_|"1688 操作超时，请稍后检查状态")?
        .map_err(|_|"1688 检查被中断")?
}

// CI uses a fresh temporary store and synthetic values only, without any
// network navigation or access to a configured account.
#[cfg(windows)]
pub fn verify(app:&AppHandle)->Result<(),String>{
    if site("fake1688.com") || site("1688.com.example.org") || !site(".1688.com") {return Err("domain filter".into());}
    let temp=tempfile::tempdir().map_err(|e|e.to_string())?;
    let window=blank(app,temp.path().to_owned())?;
    for (name,domain) in [("cookie2","1688.com"),("cookie17","login.1688.com"),("keep","www.dianxiaomi.com"),("keep","fake1688.com")]{
        let c=Cookie::build((name,"test")).domain(domain).path("/").secure(true).http_only(true).build();
        window.0.set_cookie(c).map_err(|e|e.to_string())?;
    }
    let before=snapshot(&window.0,"unchecked")?;
    if before.count!=2 || before.found!=2 {return Err(format!("bad cookie count {} / {}",before.count,before.found));}
    clear(&window.0)?;
    let all=window.0.cookies().map_err(|e|e.to_string())?;
    if all.iter().filter(|c|c.name()=="keep").count()!=2 {return Err("unrelated cookie changed".into());}
    Ok(())
}

// Read-only offer lookup for the selected procurement environment. Never return
// the session, signed URLs or unfiltered MTOP responses to the main webview.
const SKU_API: &str = "https://h5api.m.1688.com/h5/mtop.1688.wosc.queryofferskuselectormodel/1.0/";
const PRICE_API: &str = "https://h5api.m.1688.com/h5/mtop.1688.mmga.offerdetail.service/1.0/";

fn offer_session(app:AppHandle,browser:String,profile:String)->Result<(String,String),String>{
    let _lock=OPERATIONS.try_lock().map_err(|_|"1688 正在检查登录，请稍后再试")?;
    let (_,host)=crate::dianxiaomi::identity(&browser,&profile)?;
    let dir=app.path().app_local_data_dir().map_err(|_|"无法访问配置目录")?.join("dianxiaomi").join(&host);
    let temp;
    let view=if let Some(active)=app.get_webview_window(&format!("buyer-{host}")).or_else(||app.get_webview_window(&host)){
        active
    }else{
        temp=blank(&app,dir)?;
        temp.0.clone()
    };
    let list=view.cookies_for_url(Url::parse("https://h5api.m.1688.com/h5/").unwrap()).map_err(|_|"请先在设置登录 1688")?;
    let token=list.iter().find(|c|c.name()=="_m_h5_tk").and_then(|c|c.value().split('_').next())
        .filter(|v|!v.is_empty()).ok_or("请先在设置中打开 1688 并检查登录")?.to_string();
    let header=list.iter().map(|c|format!("{}={}",c.name(),c.value())).collect::<Vec<_>>().join("; ");
    Ok((token,header))
}

async fn offer_request(client:&reqwest::Client,session:&(String,String),id:&str,sku:bool)->Result<serde_json::Value,String>{
    let (endpoint,jsv,data)=if sku{
        (SKU_API,"2.7.2",serde_json::json!({"offerId":id,"useCase":"1688detail","bizScene":"pcod",
            "urlParam":"actionType=dxOrder&sk=consign"}).to_string())
    }else{
        (PRICE_API,"2.7.4",serde_json::json!({"mmgaRequest":{"serviceName":"compareOfferSelectListService",
            "offerId":id.parse::<u64>().map_err(|_|"商品编号无效")?,"queryType":"similar","querySource":"PC","needSort":true}}).to_string())
    };
    let time=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis().to_string();
    let signature=format!("{:x}",md5::compute(format!("{}&{time}&12574478&{data}",session.0)));
    let call=if sku{client.post(endpoint).form(&[("data",data.as_str())])}
        else{client.get(endpoint).query(&[("data",data.as_str())])};
    let response=call.query(&[("appKey","12574478"),("t",time.as_str()),("sign",signature.as_str()),("jsv",jsv)])
        .header("Cookie",session.1.as_str()).header("Origin","https://detail.1688.com")
        .header("Referer","https://detail.1688.com/").send().await.map_err(|_|"1688 请求超时或网络异常")?;
    if !response.status().is_success(){return Err(format!("1688 请求失败（HTTP {}）",response.status().as_u16()));}
    let body=response.json::<serde_json::Value>().await.map_err(|_|"请打开 1688 检查登录或验证提示")?;
    let ret=body["ret"].to_string();
    if !body["ret"].as_array().is_some_and(|v|v.iter().any(|r|r.as_str().is_some_and(|s|s.starts_with("SUCCESS")))){
        if ["TOKEN","SESSION","LOGIN","VALIDATE","USER_VALIDATE","RGV587","ACCESS_DENIED"].iter().any(|s|ret.contains(*s)){
            return Err("请打开 1688 完成登录或验证，再重试".into())
        }
        return Err("1688 暂未返回商品信息，请核对链接".into())
    }
    Ok(body["data"].clone())
}

#[tauri::command]
pub async fn buyer_offer(window:WebviewWindow,app:AppHandle,browser:String,profile_id:String,offer_id:String)
    ->Result<serde_json::Value,String>{
    if window.label()!="main"||offer_id.len()>18||offer_id.starts_with('0')||offer_id.is_empty()||
        !offer_id.bytes().all(|c|c.is_ascii_digit()){return Err("1688 商品编号无效".into())}
    let worker=tauri::async_runtime::spawn_blocking(move||offer_session(app,browser,profile_id));
    let session=tokio::time::timeout(Duration::from_secs(8),worker).await.map_err(|_|"1688 登录检查超时")?
        .map_err(|_|"1688 登录检查被中断")??;
    let client=reqwest::Client::builder().redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(12)).build().map_err(|_|"无法建立 1688 连接")?;
    let mut result=serde_json::json!({"id":offer_id,"prices":[],"weights":[],"shipping":null});
    let mut error=String::new();
    if let Some(sku)=match offer_request(&client,&session,&offer_id,true).await{
        Ok(v)=>Some(v),Err(e) if e.contains("验证")=>return Err(e),Err(e)=>{error=e;None}
    }{
        extract_offer(&sku,&offer_id,&mut result)?;
    }
    if result["prices"].as_array().is_some_and(Vec::is_empty){
        match offer_request(&client,&session,&offer_id,false).await{
            Ok(data)=>{
                let offer=&data["currentOffer"];
                let returned=offer["offerId"].as_str().map(str::to_owned).or_else(||offer["offerId"].as_u64().map(|v|v.to_string()))
                    .or_else(||offer["offerUrl"].as_str()?.split("/offer/").nth(1)?.split('.').next().map(str::to_owned));
                if returned.as_ref().is_some_and(|s|s!=&offer_id){return Err("备用报价商品不一致".into())}
                let text=offer["priceText"].as_str().unwrap_or("");
                let mut prices=text.split(|c:char|!c.is_ascii_digit()&&c!='.').filter_map(|s|s.parse::<f64>().ok())
                    .filter(|p|p.is_finite()&&*p>=0.).collect::<Vec<_>>();
                if prices.is_empty(){prices.extend(amount(&offer["price"]))}
                result["prices"]=serde_json::json!(prices);
                result["fallback"]=true.into();
            }
            Err(e)=>error=e
        }
    }
    if result["prices"].as_array().is_some_and(Vec::is_empty)&&result["weights"].as_array().is_some_and(Vec::is_empty){
        return Err(if error.is_empty(){"未获取价格和重量，请打开 1688 核对商品".into()}else{error})
    }
    Ok(result)
}

fn amount(v:&serde_json::Value)->Option<f64>{
    v.as_f64().or_else(||v.as_str()?.trim().parse().ok()).filter(|n|n.is_finite()&&*n>=0.)
}
fn extract_offer(data:&serde_json::Value,id:&str,out:&mut serde_json::Value)->Result<(),String>{
    let model=&data["skuSelectorBizModel"];
    let selector=&model["skuSelectorModel"];
    for v in [&model["offerId"],&selector["offerId"],&selector["tradeModel"]["offerId"]]{
        if !v.is_null()&&v.as_str().unwrap_or("")!=id&&v.as_u64().map(|n|n.to_string()).as_deref()!=Some(id){
            return Err("1688 返回的商品与来源不一致".into())
        }
    }
    let values=|v:&serde_json::Value|match v{
        serde_json::Value::Array(a)=>a.clone(),
        serde_json::Value::Object(m)=>m.values().cloned().collect(),
        _=>Vec::new()
    };
    let prices=values(&selector["tradeModel"]["skuMap"]).iter().filter_map(|s|amount(&s["price"])).collect::<Vec<_>>();
    let mut weights=Vec::new();
    for freight in [&selector["freightInfo"],&model["extraInfo"]["freightInfo"]]{
        if out["shipping"].is_null(){out["shipping"]=serde_json::json!(amount(&freight["totalCost"]));}
        weights.extend(values(&freight["skuWeight"]).iter().filter_map(amount).filter(|w|*w>0.));
        weights.extend(amount(&freight["unitWeight"]).filter(|w|*w>0.));
    }
    out["prices"]=serde_json::json!(prices);
    out["weights"]=serde_json::json!(weights);
    Ok(())
}

#[cfg(test)]
mod offer_tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn extract_only_numbers_and_verify_id(){
        let data=json!({"skuSelectorBizModel":{"offerId":"123",
            "skuSelectorModel":{"tradeModel":{"skuMap":[{"price":"45.3"},{"price":62},{"price":null}]},
                "freightInfo":{"totalCost":"0","skuWeight":{"a":"0.6","b":0.68}}},
            "extraInfo":{"freightInfo":{"unitWeight":"0.45","totalCost":9}}
        }});
        let mut out=json!({});
        extract_offer(&data,"123",&mut out).unwrap();
        assert_eq!(out,json!({"weights":[0.6,0.68,0.45],"prices":[45.3,62.0],"shipping":0.0}));
        assert!(extract_offer(&data,"321",&mut out).is_err());
    }
}
