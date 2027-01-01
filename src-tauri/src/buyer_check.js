(() => {
  if (location.origin !== 'https://work.1688.com') return
  let attempts=0
  function check(){
    const text=document.body?.innerText || ''
    const login=/请登录|请先登录|扫码登录|密码登录|亲，请登录/.test(text)
    const blocked=/安全验证|滑块验证|访问受限|网络异常|访问被拒绝/.test(text)
    const buyer=/买家工作台|已买到的货品|我的采购|采购管理|待买家付款|我的订单/.test(text)
    const identity=/退出登录|安全退出|退出账号|退出帐号/.test(text)
      || document.querySelector('a[href*="logout"],a[href*="logOut"]')
    if (!blocked && !login && buyer && (identity || /待付款\s*\d+|待收货\s*\d+|待发货\s*\d+/.test(text))) {
      document.title='mprofile:buyer:in'
    } else if (++attempts<12) setTimeout(check,450)
    else document.title=login && !blocked ? 'mprofile:buyer:out' : 'mprofile:buyer:unknown'
  }
  check()
})()
