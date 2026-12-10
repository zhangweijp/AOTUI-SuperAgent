# D01/D02 R2 + D03 · 实施路线独立审核

Owner 已确认先发布五个平台包再独立开发 AOTUI-SuperAgent。本轮仅审核实施计划；不要访问 .env、执行 npm publish、创建仓库、修改源码或冻结契约。

阅读本目录 01–04、batches/IM00–09 与 review-manifest-r2.md。核对真实 package.json/lockfiles、scripts/release-local.mjs、consumer-boundary、Core bundle/Driver patch 和公开 exports。重点检查 REL00–05 的版本、tarball、两次独立构建、三种 consumer、无凭证验证、部分发布/unknown、tag 及 Registry 重装；独立产品仓的依赖/patch/设计迁入与 Memory 权威；双仓 IM01/02/04/05 的公开版本交接；PBR01–08 与原188条验收、C0 cancel_task、H/P、OFF-R3.1-01 全部继承。当前 reviews/noise 缺失，不得虚构原稿或丢弃下游条件。区分已存在基础能力与未来 managed Host/P01。

Astra / Carbon 各输出独立 review-astra-r2.md / review-carbon-r2.md，明确 APPROVE / APPROVE WITH CONDITIONS / REQUEST CHANGES、P0–P3、位置、实际缺口、最小改法与验收。双方均审完整计划。计划通过不等于授权公开发布或建仓。
