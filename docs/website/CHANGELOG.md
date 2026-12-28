# Changelog

## [2.11.1](https://github.com/Heey-Global/verity/compare/website-v2.11.0...website-v2.11.1) (2026-12-28)


### Bug Fixes

* **website:** stop writing a web server access log ([#3802](https://github.com/Heey-Global/verity/issues/3802)) ([bdbe9f3](https://github.com/Heey-Global/verity/commit/bdbe9f3a536129f457c62377858d0618e63a6dfd))

## [2.11.0](https://github.com/Heey-Global/verity/compare/website-v2.10.1...website-v2.11.0) (2026-12-28)


### Features

* **website:** add a privacy policy in English and German ([#3799](https://github.com/Heey-Global/verity/issues/3799)) ([b1349d7](https://github.com/Heey-Global/verity/commit/b1349d72993e9682f0fa361b8c4026007c769c1a))

## [2.10.1](https://github.com/Heey-Global/verity/compare/website-v2.10.0...website-v2.10.1) (2026-12-07)


### Bug Fixes

* **installer:** repair a promoted server with a stopped bootstrap container ([#3335](https://github.com/Heey-Global/verity/issues/3335)) ([da0661d](https://github.com/Heey-Global/verity/commit/da0661d7b805f8c4a2651d52a9d07768e0174db1))

## [2.10.0](https://github.com/Heey-Global/verity/compare/website-v2.9.1...website-v2.10.0) (2026-12-02)


### Features

* show invited members only what their project rights allow ([#3181](https://github.com/Heey-Global/verity/issues/3181)) ([d0284c1](https://github.com/Heey-Global/verity/commit/d0284c128a6553029fd32cbb890e705facbd10bb))

## [2.9.1](https://github.com/Heey-Global/verity/compare/website-v2.9.0...website-v2.9.1) (2026-12-01)


### Bug Fixes

* **website:** enable Umami campaign attribution on production hosts ([#3136](https://github.com/Heey-Global/verity/issues/3136)) ([bf1c034](https://github.com/Heey-Global/verity/commit/bf1c034f1b6e501fccfd829bc421818dca5f3cc6))

## [2.9.0](https://github.com/Heey-Global/verity/compare/website-v2.8.2...website-v2.9.0) (2026-11-30)


### Features

* **website:** track key interactions with Umami ([#3113](https://github.com/Heey-Global/verity/issues/3113)) ([23c8530](https://github.com/Heey-Global/verity/commit/23c8530fb36d846e83df7fa62fbf3f2eb2c005bb))

## [2.8.2](https://github.com/Heey-Global/verity/compare/website-v2.8.1...website-v2.8.2) (2026-11-30)


### Bug Fixes

* **website:** switch analytics to Umami ([#3105](https://github.com/Heey-Global/verity/issues/3105)) ([2b489a6](https://github.com/Heey-Global/verity/commit/2b489a60d80911842fea9cc48e1f36d95a5e88bc))

## [2.8.1](https://github.com/Heey-Global/verity/compare/website-v2.8.0...website-v2.8.1) (2026-11-05)


### Bug Fixes

* **installer:** clean pairing leftovers and tolerate vanished containers ([#2260](https://github.com/Heey-Global/verity/issues/2260)) ([d6114aa](https://github.com/Heey-Global/verity/commit/d6114aa2ac51179fd5d4afb7d257ca81ae3dc24d))
* **server:** back off PR polling without CI and scan local projects ([#2263](https://github.com/Heey-Global/verity/issues/2263)) ([7d6ceed](https://github.com/Heey-Global/verity/commit/7d6ceed1ee1b74a82a795c95770f1cfc4baeb240))

## [2.8.0](https://github.com/Heey-Global/verity/compare/website-v2.7.0...website-v2.8.0) (2026-11-01)


### Features

* **mcp:** discover OAuth and complete native/web sign-ins ([#2160](https://github.com/Heey-Global/verity/issues/2160)) ([d23b893](https://github.com/Heey-Global/verity/commit/d23b893d390210052c61477f08efb84c982c65b2))

## [2.7.0](https://github.com/Heey-Global/verity/compare/website-v2.6.0...website-v2.7.0) (2026-11-01)


### Features

* **self-update:** install archive-only gVisor releases through the update path ([#2140](https://github.com/Heey-Global/verity/issues/2140)) ([cb981b0](https://github.com/Heey-Global/verity/commit/cb981b014341a07ab3e57128f8f79621e056da79))

## [2.6.0](https://github.com/Heey-Global/verity/compare/website-v2.5.3...website-v2.6.0) (2026-10-31)


### Features

* **qa:** add bounded CI and release analysis ([#2111](https://github.com/Heey-Global/verity/issues/2111)) ([702760b](https://github.com/Heey-Global/verity/commit/702760bba7c640d680422c37d60753eb6bbd837e))

## [2.5.3](https://github.com/Heey-Global/verity/compare/website-v2.5.2...website-v2.5.3) (2026-10-25)


### Bug Fixes

* **server:** reduce query churn and safely maintain host containers ([#1906](https://github.com/Heey-Global/verity/issues/1906)) ([1947cdb](https://github.com/Heey-Global/verity/commit/1947cdb00cbfdbfb5c33f4eba129f71c5e90701a))

## [2.5.2](https://github.com/Heey-Global/verity/compare/website-v2.5.1...website-v2.5.2) (2026-10-21)


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged:1.31-alpine docker digest to b5047b9 ([#1747](https://github.com/Heey-Global/verity/issues/1747)) ([1914469](https://github.com/Heey-Global/verity/commit/1914469e75718e3b66100d00b489258cbf4fc6f7))

## [2.5.1](https://github.com/Heey-Global/verity/compare/website-v2.5.0...website-v2.5.1) (2026-10-20)


### Bug Fixes

* **github:** explain and recover missing commit-status permissions ([#1737](https://github.com/Heey-Global/verity/issues/1737)) ([2a2b781](https://github.com/Heey-Global/verity/commit/2a2b7813df93f27a68b92123b3399fe9492545d9))

## [2.5.0](https://github.com/Heey-Global/verity/compare/website-v2.4.0...website-v2.5.0) (2026-10-18)


### Features

* **website:** open the homepage with the three promises behind the headline ([#1694](https://github.com/Heey-Global/verity/issues/1694)) ([6425fd8](https://github.com/Heey-Global/verity/commit/6425fd8248da152e4d015497065e5ce229649e79))

## [2.4.0](https://github.com/Heey-Global/verity/compare/website-v2.3.0...website-v2.4.0) (2026-10-17)


### Features

* **website:** focus the homepage on six blocks around agent security ([#1680](https://github.com/Heey-Global/verity/issues/1680)) ([c3cf16b](https://github.com/Heey-Global/verity/commit/c3cf16b4029f0c0e624fa2e1e8916e46bdbb81de))

## [2.3.0](https://github.com/Heey-Global/verity/compare/website-v2.2.2...website-v2.3.0) (2026-10-16)


### Features

* **website:** render product images from the app and rebuild the homepage ([#1657](https://github.com/Heey-Global/verity/issues/1657)) ([79eac56](https://github.com/Heey-Global/verity/commit/79eac56417ef70c019c71a18f401f5e1666b9c23))

## [2.2.2](https://github.com/Heey-Global/verity/compare/website-v2.2.1...website-v2.2.2) (2026-10-15)


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged:1.31-alpine docker digest to 378d0c3 ([#1647](https://github.com/Heey-Global/verity/issues/1647)) ([678a66d](https://github.com/Heey-Global/verity/commit/678a66da0d33a653db2f8c8c030e1e527ea79ac8))

## [2.2.1](https://github.com/Heey-Global/verity/compare/website-v2.2.0...website-v2.2.1) (2026-10-13)


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged:1.31-alpine docker digest to 884e0b7 ([#1569](https://github.com/Heey-Global/verity/issues/1569)) ([7396e44](https://github.com/Heey-Global/verity/commit/7396e44d888a0f148b14fdb29adcc77c8aa71180))

## [2.2.0](https://github.com/Heey-Global/verity/compare/website-v2.1.1...website-v2.2.0) (2026-10-07)


### Features

* **website:** announce beta testing and link development ([#1266](https://github.com/Heey-Global/verity/issues/1266)) ([4f433eb](https://github.com/Heey-Global/verity/commit/4f433eb01bda78a6287b0f200c8e2b2320c44a3f))

## [2.1.1](https://github.com/Heey-Global/verity/compare/website-v2.1.0...website-v2.1.1) (2026-10-06)


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged:1.31-alpine docker digest to b9241c6 ([#1188](https://github.com/Heey-Global/verity/issues/1188)) ([dbb196b](https://github.com/Heey-Global/verity/commit/dbb196bc443b65ddf2b89abe16f65e4d4dc59347))

## [2.1.0](https://github.com/Heey-Global/verity/compare/website-v2.0.2...website-v2.1.0) (2026-10-03)


### Features

* **release:** add staging channels and production promotion ([#1035](https://github.com/Heey-Global/verity/issues/1035)) ([55a7aea](https://github.com/Heey-Global/verity/commit/55a7aea98f8e2bb3aedbf8d6b84a19c0692ce2de))

## [2.0.2](https://github.com/Heey-Global/verity/compare/website-v2.0.1...website-v2.0.2) (2026-10-03)


### Bug Fixes

* **security:** verify server images before installation and updates ([#1018](https://github.com/Heey-Global/verity/issues/1018)) ([fdf09e0](https://github.com/Heey-Global/verity/commit/fdf09e0d32889d87417d8d46ea9dea5ce47c565a))

## [2.0.1](https://github.com/Heey-Global/verity/compare/website-v2.0.0...website-v2.0.1) (2026-10-02)


### Bug Fixes

* **installer:** preserve sudo terminal and filter Docker pairing addresses ([#1013](https://github.com/Heey-Global/verity/issues/1013)) ([6c7b118](https://github.com/Heey-Global/verity/commit/6c7b1184f0814a7d60cca549a4f3628917c76f8f))

## [2.0.0](https://github.com/Heey-Global/verity/compare/website-v1.6.5...website-v2.0.0) (2026-09-30)


### ⚠ BREAKING CHANGES

* **tasks:** Remove GET /issues and /tasks routes and the mobile task API.

### Code Refactoring

* **tasks:** remove retired issues and plan board ([#922](https://github.com/Heey-Global/verity/issues/922)) ([663e4c5](https://github.com/Heey-Global/verity/commit/663e4c593ba03bc99884159362a1144ef8f26e8f))

## [1.6.5](https://github.com/Heey-Global/verity/compare/website-v1.6.4...website-v1.6.5) (2026-09-29)


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged:1.31-alpine docker digest to 26b0bf6 ([#878](https://github.com/Heey-Global/verity/issues/878)) ([b586c8a](https://github.com/Heey-Global/verity/commit/b586c8aa4f8d0903369ca4f5b6874899ac5c7a31))

## [1.6.4](https://github.com/Heey-Global/verity/compare/website-v1.6.3...website-v1.6.4) (2026-09-23)


### Bug Fixes

* **deploy:** reconcile host Docker runtimes before activating a release ([#660](https://github.com/Heey-Global/verity/issues/660)) ([b5053a3](https://github.com/Heey-Global/verity/commit/b5053a345e5ac661e5188c46d18dcc428c107eb7))

## [1.6.3](https://github.com/Heey-Global/verity/compare/website-v1.6.2...website-v1.6.3) (2026-09-23)


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged:1.31-alpine docker digest to 6a23acd ([#652](https://github.com/Heey-Global/verity/issues/652)) ([e81562e](https://github.com/Heey-Global/verity/commit/e81562eea4c439c0c43bf0036cae3edccdd6338f))

## [1.6.2](https://github.com/Heey-Global/verity/compare/website-v1.6.1...website-v1.6.2) (2026-09-22)


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged:1.31-alpine docker digest to e75f898 ([#616](https://github.com/Heey-Global/verity/issues/616)) ([2b5ec38](https://github.com/Heey-Global/verity/commit/2b5ec388f45ae3ccc9b2132fa1cf0b835908e1f0))

## [1.6.1](https://github.com/Heey-Global/verity/compare/website-v1.6.0...website-v1.6.1) (2026-09-16)


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged:1.31-alpine docker digest to b54ac35 ([#375](https://github.com/Heey-Global/verity/issues/375)) ([6d04d2f](https://github.com/Heey-Global/verity/commit/6d04d2fb5f142c3821ec73d4e6c1d2da82a324a3))
* **installer:** prevent stale interactive reinstall ([#379](https://github.com/Heey-Global/verity/issues/379)) ([d71dc54](https://github.com/Heey-Global/verity/commit/d71dc54e464fb7ed09fcbdef0fb35010683499d2))

## [1.6.0](https://github.com/Heey-Global/verity/compare/website-v1.5.1...website-v1.6.0) (2026-09-15)


### Features

* **deploy:** enable arm64 hosts ([#332](https://github.com/Heey-Global/verity/issues/332)) ([eb92547](https://github.com/Heey-Global/verity/commit/eb9254752fbfd70e10832c0ba8c8640b159d4797))
* **installer:** improve download progress and output hierarchy ([1ef36f3](https://github.com/Heey-Global/verity/commit/1ef36f3ef377251276faa1c803b0bfe27c4c2d6c))
* **installer:** show inline download progress ([150530a](https://github.com/Heey-Global/verity/commit/150530ad466dd9525bbf7ef31b26075a58ea848e))
* **installer:** show installation progress ([7f2cef1](https://github.com/Heey-Global/verity/commit/7f2cef19c79d00688061f4ae4a75c0ba7b46f96c))
* **installer:** show installation progress ([d805252](https://github.com/Heey-Global/verity/commit/d80525295f477dad74ae218ba7d25be4db18002c))
* **mcp:** support OAuth connections ([#225](https://github.com/Heey-Global/verity/issues/225)) ([181b277](https://github.com/Heey-Global/verity/commit/181b277eb33371270388e3bc7def4bb417c79821))


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged docker tag to v1.31 ([#285](https://github.com/Heey-Global/verity/issues/285)) ([a36a64f](https://github.com/Heey-Global/verity/commit/a36a64fd0cdab1bf0789dff3c0e5b0af87917da1))
* **deps:** update nginxinc/nginx-unprivileged:1.31-alpine docker digest to 19c132c ([#342](https://github.com/Heey-Global/verity/issues/342)) ([e718ccb](https://github.com/Heey-Global/verity/commit/e718ccbbdaa52d5534969e0321ff537f3ad64065))
* **github:** return manifest callbacks through the app ([768e5c0](https://github.com/Heey-Global/verity/commit/768e5c0fe74110ce6de2c752be9d73c61d38f912))
* **github:** route organization setup through public bridge ([1ce4932](https://github.com/Heey-Global/verity/commit/1ce4932bc11576404d9c4b2231a40cc018673ec5))
* **installer:** fence unpaired retries at bootstrap ([a4a52ea](https://github.com/Heey-Global/verity/commit/a4a52ea2ae7994678164c218bf8dccab5afbfdff))
* **installer:** handle existing deployments safely ([b8419ea](https://github.com/Heey-Global/verity/commit/b8419ea0f714d33a5504ddc4cef231526570d395))
* **installer:** handle existing deployments safely ([2582c19](https://github.com/Heey-Global/verity/commit/2582c1907bf2e573640967e71f6adcb25d9faf71))
* **installer:** honor explicit bootstrap image ([9a93173](https://github.com/Heey-Global/verity/commit/9a93173b3b2b7d27acf8e4f002ebe07efed7bb5a))
* **installer:** recover the sealed server image ([256ca76](https://github.com/Heey-Global/verity/commit/256ca76b410fcefa6c898e4233c46e5d74ab77ef))
* **installer:** recover the sealed server image ([e1a6d7d](https://github.com/Heey-Global/verity/commit/e1a6d7d120ee7b626d1a006cdbb55b9660a3d61a))
* **installer:** resume unpaired setup on latest release ([83ef246](https://github.com/Heey-Global/verity/commit/83ef2464d9d49894db6a11522f64cdf992359bcc))
* **installer:** retain explicit image fence ([d7135a6](https://github.com/Heey-Global/verity/commit/d7135a6ebb32dcc5b1a9017f829230183fd611f7))
* **mobile:** authorize GitHub HTTPS callbacks ([#227](https://github.com/Heey-Global/verity/issues/227)) ([ae00382](https://github.com/Heey-Global/verity/commit/ae003829defb4ddfb2b7fc389eed13ddc9c7e963))
* **website:** harden GitHub App bridge ([9eb6f6c](https://github.com/Heey-Global/verity/commit/9eb6f6cefd3c32c0b9698ef7a4ac5168d00e0050))

## [1.5.1](https://github.com/Heey-Global/verity/compare/website-v1.5.0...website-v1.5.1) (2026-09-15)


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged:1.31-alpine docker digest to 19c132c ([#342](https://github.com/Heey-Global/verity/issues/342)) ([e718ccb](https://github.com/Heey-Global/verity/commit/e718ccbbdaa52d5534969e0321ff537f3ad64065))

## [1.5.0](https://github.com/Heey-Global/verity/compare/website-v1.4.1...website-v1.5.0) (2026-09-14)


### Features

* **deploy:** enable arm64 hosts ([#332](https://github.com/Heey-Global/verity/issues/332)) ([eb92547](https://github.com/Heey-Global/verity/commit/eb9254752fbfd70e10832c0ba8c8640b159d4797))

## [1.4.1](https://github.com/Heey-Global/verity/compare/website-v1.4.0...website-v1.4.1) (2026-09-14)


### Bug Fixes

* **deps:** update nginxinc/nginx-unprivileged docker tag to v1.31 ([#285](https://github.com/Heey-Global/verity/issues/285)) ([a36a64f](https://github.com/Heey-Global/verity/commit/a36a64fd0cdab1bf0789dff3c0e5b0af87917da1))

## [1.4.0](https://github.com/Heey-Global/verity/compare/website-v1.3.5...website-v1.4.0) (2026-09-13)


### Features

* **mcp:** support OAuth connections ([#225](https://github.com/Heey-Global/verity/issues/225)) ([181b277](https://github.com/Heey-Global/verity/commit/181b277eb33371270388e3bc7def4bb417c79821))


### Bug Fixes

* **mobile:** authorize GitHub HTTPS callbacks ([#227](https://github.com/Heey-Global/verity/issues/227)) ([ae00382](https://github.com/Heey-Global/verity/commit/ae003829defb4ddfb2b7fc389eed13ddc9c7e963))

## [1.3.5](https://github.com/Heey-Global/verity/compare/website-v1.3.4...website-v1.3.5) (2026-09-12)


### Bug Fixes

* **installer:** recover the sealed server image ([256ca76](https://github.com/Heey-Global/verity/commit/256ca76b410fcefa6c898e4233c46e5d74ab77ef))
* **installer:** recover the sealed server image ([e1a6d7d](https://github.com/Heey-Global/verity/commit/e1a6d7d120ee7b626d1a006cdbb55b9660a3d61a))

## [1.3.4](https://github.com/Heey-Global/verity/compare/website-v1.3.3...website-v1.3.4) (2026-09-11)


### Bug Fixes

* **installer:** handle existing deployments safely ([b8419ea](https://github.com/Heey-Global/verity/commit/b8419ea0f714d33a5504ddc4cef231526570d395))
* **installer:** handle existing deployments safely ([2582c19](https://github.com/Heey-Global/verity/commit/2582c1907bf2e573640967e71f6adcb25d9faf71))

## [1.3.3](https://github.com/Heey-Global/verity/compare/website-v1.3.2...website-v1.3.3) (2026-09-11)


### Bug Fixes

* **github:** route organization setup through public bridge ([1ce4932](https://github.com/Heey-Global/verity/commit/1ce4932bc11576404d9c4b2231a40cc018673ec5))

## [1.3.2](https://github.com/Heey-Global/verity/compare/website-v1.3.1...website-v1.3.2) (2026-09-10)


### Bug Fixes

* **github:** return manifest callbacks through the app ([768e5c0](https://github.com/Heey-Global/verity/commit/768e5c0fe74110ce6de2c752be9d73c61d38f912))
* **website:** harden GitHub App bridge ([9eb6f6c](https://github.com/Heey-Global/verity/commit/9eb6f6cefd3c32c0b9698ef7a4ac5168d00e0050))

## [1.3.1](https://github.com/Heey-Global/verity/compare/website-v1.3.0...website-v1.3.1) (2026-09-07)


### Bug Fixes

* **installer:** fence unpaired retries at bootstrap ([a4a52ea](https://github.com/Heey-Global/verity/commit/a4a52ea2ae7994678164c218bf8dccab5afbfdff))
* **installer:** retain explicit image fence ([d7135a6](https://github.com/Heey-Global/verity/commit/d7135a6ebb32dcc5b1a9017f829230183fd611f7))

## [1.3.0](https://github.com/Heey-Global/verity/compare/website-v1.2.1...website-v1.3.0) (2026-09-06)


### Features

* **installer:** improve download progress and output hierarchy ([1ef36f3](https://github.com/Heey-Global/verity/commit/1ef36f3ef377251276faa1c803b0bfe27c4c2d6c))
* **installer:** show inline download progress ([150530a](https://github.com/Heey-Global/verity/commit/150530ad466dd9525bbf7ef31b26075a58ea848e))

## [1.2.1](https://github.com/Heey-Global/verity/compare/website-v1.2.0...website-v1.2.1) (2026-09-06)


### Bug Fixes

* **installer:** honor explicit bootstrap image ([9a93173](https://github.com/Heey-Global/verity/commit/9a93173b3b2b7d27acf8e4f002ebe07efed7bb5a))
* **installer:** resume unpaired setup on latest release ([83ef246](https://github.com/Heey-Global/verity/commit/83ef2464d9d49894db6a11522f64cdf992359bcc))

## [1.2.0](https://github.com/Heey-Global/verity/compare/website-v1.1.0...website-v1.2.0) (2026-09-06)


### Features

* **installer:** show installation progress ([7f2cef1](https://github.com/Heey-Global/verity/commit/7f2cef19c79d00688061f4ae4a75c0ba7b46f96c))
* **installer:** show installation progress ([d805252](https://github.com/Heey-Global/verity/commit/d80525295f477dad74ae218ba7d25be4db18002c))

## [1.1.0](https://github.com/Heey-Global/verity/compare/website-v1.0.0...website-v1.1.0) (2026-08-31)


### Features

* **deploy:** add installer host preflight ([4bbdbfc](https://github.com/Heey-Global/verity/commit/4bbdbfca1f3e5b89bdd6b8bc66002c04ec5c1ee2))
* **deploy:** add installer host preflight ([c67cb75](https://github.com/Heey-Global/verity/commit/c67cb75372c50006bc40dad9e6ec03230cc36e1e))
* import Verity public source snapshot ([b6df3cd](https://github.com/Heey-Global/verity/commit/b6df3cdc1ff9f298de8cf04277aad9e2d9644ce3))
* publish Verity public source snapshot ([eb54199](https://github.com/Heey-Global/verity/commit/eb541995dae084c04d97b7eb1c050855a611c823))


### Bug Fixes

* harden imported Verity source snapshot ([d2868bb](https://github.com/Heey-Global/verity/commit/d2868bb6396cb2ba4923a1db60f957db10efb603))

## Website changelog

Public Verity website release history starts with this repository. Earlier
private development history is intentionally not published.
