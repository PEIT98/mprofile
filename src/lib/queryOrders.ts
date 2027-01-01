// Public order API. The implementation is split by business domain.
export { queryCatalog, editShopGroup, type ShopEdit } from './dxm/shops'
export { queryOrders, transitionPackages } from './dxm/orders'
export { queryProviders, replaceTracking, shipPackage, printLabel, confirmLabel } from './dxm/logistics'
export { savePicking, savePickingBatch } from './dxm/remarks'
export { saveContactBatch } from './dxm/contacts'
export { packageService, type PackageService } from './dxm/detail'
