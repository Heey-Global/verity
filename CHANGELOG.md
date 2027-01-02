# Changelog

## Unreleased

### Bug Fixes

- **web:** Include the CSS-variable theme tint fix in the Server image so the bundled `/app/` client starts without a `tint()` error. Native hex color output is unchanged ([#1582](https://github.com/Heey-Global/verity/pull/1582)).

## [4.143.2](https://github.com/Heey-Global/verity/compare/v4.143.1...v4.143.2) (2027-01-02)


### Bug Fixes

* **push:** announce a question only when the overview shows it ([#3854](https://github.com/Heey-Global/verity/issues/3854)) ([e9f19f6](https://github.com/Heey-Global/verity/commit/e9f19f67f88486b39541c081012ae7bb8ec7f0a6))
* **review:** clear dependency automation pull requests in sessions ([#3852](https://github.com/Heey-Global/verity/issues/3852)) ([b2f0d85](https://github.com/Heey-Global/verity/commit/b2f0d855f034ac87b3224bfd3b2e181d3b3bc50c))
* **session:** deliver changing session state with the message, not the system prompt ([#3842](https://github.com/Heey-Global/verity/issues/3842)) ([0a581d4](https://github.com/Heey-Global/verity/commit/0a581d4c9680c3914a23e77b923094caef3a60ff))

## [4.143.1](https://github.com/Heey-Global/verity/compare/v4.143.0...v4.143.1) (2027-01-01)


### Bug Fixes

* **backup:** check space for the whole backup before copying repositories ([#3835](https://github.com/Heey-Global/verity/issues/3835)) ([a22b84a](https://github.com/Heey-Global/verity/commit/a22b84af568fa4da6a2e55d0d8c7c2e7a2796ff7))
* **deps:** resolve known vulnerabilities and keep npm overrides up to date ([#3826](https://github.com/Heey-Global/verity/issues/3826)) ([813b752](https://github.com/Heey-Global/verity/commit/813b752aca4b451773c67e606347c7ac3ed77417))
* **deps:** update dependency graphql to v17.2.0 ([#3830](https://github.com/Heey-Global/verity/issues/3830)) ([7ec99fe](https://github.com/Heey-Global/verity/commit/7ec99fe11d9f75d2a69163d2e517e78e2c9de6ba))
* **deps:** update dependency minimatch to v11.0.28 ([#3818](https://github.com/Heey-Global/verity/issues/3818)) ([6006836](https://github.com/Heey-Global/verity/commit/6006836dd46d09d4e80c84ccb8aa4a2c8cfdda8c))
* **deps:** update dependency minimatch to v11.0.30 ([#3827](https://github.com/Heey-Global/verity/issues/3827)) ([debd3a5](https://github.com/Heey-Global/verity/commit/debd3a53563d2cab5117e2a736d334ecc7cd0e92))
* **deps:** update gvisor runtime to v20261228 ([#3820](https://github.com/Heey-Global/verity/issues/3820)) ([da8ee5a](https://github.com/Heey-Global/verity/commit/da8ee5a6c955f86a6683cfb7c3741742e2f8eaf6))
* **egress:** keep approved destinations open through rule changes and DNS failures ([#3838](https://github.com/Heey-Global/verity/issues/3838)) ([a5b0daf](https://github.com/Heey-Global/verity/commit/a5b0dafb86ad3ea9760ea28ed1d022c7a999078f))
* **meetings:** keep long live meetings transcribed, saved and analyzed ([#3831](https://github.com/Heey-Global/verity/issues/3831)) ([254cc10](https://github.com/Heey-Global/verity/commit/254cc10ce135f76027fdf4f1f1f0d9454e824bf6))
* **server:** keep the server responsive while it starts frequent docker commands ([#3832](https://github.com/Heey-Global/verity/issues/3832)) ([b9af7a3](https://github.com/Heey-Global/verity/commit/b9af7a3acb768247f63af747f0ef6cf118dd2648))
* **session:** queue messages sent while a finished agent's output is still arriving ([#3823](https://github.com/Heey-Global/verity/issues/3823)) ([49290b0](https://github.com/Heey-Global/verity/commit/49290b0ef0bd9821cf8da99f0cde1f7882828c82))
* **session:** show and merge the next pull request of a reused branch ([#3839](https://github.com/Heey-Global/verity/issues/3839)) ([9fe97e1](https://github.com/Heey-Global/verity/commit/9fe97e17bfa8e6f863b346d32577f7d484dcd4bc))
* **session:** show the next pull request of a reused branch in the progress bar ([#3825](https://github.com/Heey-Global/verity/issues/3825)) ([12ddcd8](https://github.com/Heey-Global/verity/commit/12ddcd842253727c3cad222d3d1d225e003c1bf7))
* **vulnerabilities:** open findings from Home and rescan after a merge ([#3824](https://github.com/Heey-Global/verity/issues/3824)) ([e52cb55](https://github.com/Heey-Global/verity/commit/e52cb5575090d5631ad5d361832e0aad270ccdca))


### Performance Improvements

* **backup:** free each private Git copy as the backup takes it over ([#3836](https://github.com/Heey-Global/verity/issues/3836)) ([97ee068](https://github.com/Heey-Global/verity/commit/97ee06811ce62cca6fa50ebe809f138d7d857d95))
* **server:** read project worktrees once per listener refresh ([#3834](https://github.com/Heey-Global/verity/issues/3834)) ([42eb727](https://github.com/Heey-Global/verity/commit/42eb727fad10f62067e5fd3693198432800f3760))

## [4.143.0](https://github.com/Heey-Global/verity/compare/v4.142.1...v4.143.0) (2026-12-30)


### Features

* **backup:** explain compact estimates and measured worktree bytes ([#3808](https://github.com/Heey-Global/verity/issues/3808)) ([46d9bc5](https://github.com/Heey-Global/verity/commit/46d9bc5b4d838608ef831f5ea2890dc04019a33f))
* **sandbox:** show what holds a sandbox update and continue by itself ([#3790](https://github.com/Heey-Global/verity/issues/3790)) ([5235053](https://github.com/Heey-Global/verity/commit/523505336bb87ffcbca2e3de609788fca7e1adc6))
* **server:** allow verified npm security fixes during the three-day release delay ([#3807](https://github.com/Heey-Global/verity/issues/3807)) ([7cd2e80](https://github.com/Heey-Global/verity/commit/7cd2e80bfb60a1dbfc4460f06cb1793314f1308f))
* **storage:** remove finished checkouts without a session ([#3788](https://github.com/Heey-Global/verity/issues/3788)) ([62eeded](https://github.com/Heey-Global/verity/commit/62eededcc8151d960f1ebdbb085e58fc5e095168))
* **website:** add a privacy policy in English and German ([#3799](https://github.com/Heey-Global/verity/issues/3799)) ([b1349d7](https://github.com/Heey-Global/verity/commit/b1349d72993e9682f0fa361b8c4026007c769c1a))


### Bug Fixes

* **backup:** isolate Git verification failures in compact backups ([#3783](https://github.com/Heey-Global/verity/issues/3783)) ([083186c](https://github.com/Heey-Global/verity/commit/083186c69f4950d2cc588c14fed60861274622f2))
* **backup:** omit verified duplicate worktree dependencies from compact backups ([#3800](https://github.com/Heey-Global/verity/issues/3800)) ([b99a903](https://github.com/Heey-Global/verity/commit/b99a903df54427857445c123541b1dd20882d095))
* **deps:** bump node-forge from 1.4.5 to 1.5.0 ([#3803](https://github.com/Heey-Global/verity/issues/3803)) ([b8dca70](https://github.com/Heey-Global/verity/commit/b8dca701323cbbfb677a8fef9c6b6daf9bb9057f))
* **deps:** update agent clis ([#3795](https://github.com/Heey-Global/verity/issues/3795)) ([11a5e97](https://github.com/Heey-Global/verity/commit/11a5e97517bf65a5968eed1e23a5f154ef2dfeed))
* **deps:** update dependency @agentclientprotocol/claude-agent-acp to v0.120.1 ([#3813](https://github.com/Heey-Global/verity/issues/3813)) ([2bd474c](https://github.com/Heey-Global/verity/commit/2bd474c5b288e10077246e89767df5161caeea76))
* **deps:** update dependency @agentclientprotocol/sdk to v2.16.1 ([#3791](https://github.com/Heey-Global/verity/issues/3791)) ([0cca76c](https://github.com/Heey-Global/verity/commit/0cca76cb1f2695961a4395263f7e363f23393744))
* **deps:** update dependency @fastify/compress to v9.4.3 ([#3792](https://github.com/Heey-Global/verity/issues/3792)) ([e18d9b6](https://github.com/Heey-Global/verity/commit/e18d9b63c0015beafaeac4e6447072b6512cd6c6))
* **deps:** update dependency fast-xml-parser to v5.12.2 ([#3793](https://github.com/Heey-Global/verity/issues/3793)) ([6700d90](https://github.com/Heey-Global/verity/commit/6700d90d3bc5e55a5f28b48a99fb5a5d425674ea))
* **deps:** update dependency minimatch to v11.0.27 ([#3794](https://github.com/Heey-Global/verity/issues/3794)) ([d9af23d](https://github.com/Heey-Global/verity/commit/d9af23d35f9d5d84182293530ec574162b0a13e4))
* **deps:** update gvisor runtime to v20261226 ([#3809](https://github.com/Heey-Global/verity/issues/3809)) ([f313912](https://github.com/Heey-Global/verity/commit/f3139120745c6d461cb9a63c94157bcf059839b4))
* **egress:** keep the host service alive on a refused start and verify it on updates ([#3787](https://github.com/Heey-Global/verity/issues/3787)) ([d9d5951](https://github.com/Heey-Global/verity/commit/d9d595184f8e300d6269de49460428e794d50088))
* **planning:** show one plan card and keep the composer on screen ([#3810](https://github.com/Heey-Global/verity/issues/3810)) ([594e37c](https://github.com/Heey-Global/verity/commit/594e37c18f534703f112fb77a439a6a8912ac075))
* **server:** log in when fetching the merged base after a pull request merge ([#3797](https://github.com/Heey-Global/verity/issues/3797)) ([9979ffe](https://github.com/Heey-Global/verity/commit/9979ffe747b7ce5851566d5951e05f30144faabb))
* **session:** stop idle sessions from flickering as working in the list ([#3814](https://github.com/Heey-Global/verity/issues/3814)) ([3c33a59](https://github.com/Heey-Global/verity/commit/3c33a59b14e2802857dbf42f65216f2abaab9c3f))
* **storage:** keep checkouts that nested packages link into ([#3798](https://github.com/Heey-Global/verity/issues/3798)) ([711267e](https://github.com/Heey-Global/verity/commit/711267e2ec530f817dd121d20e9fd902ab0d5fd2))
* **storage:** review checkouts registered inside a sandbox ([#3784](https://github.com/Heey-Global/verity/issues/3784)) ([8896a03](https://github.com/Heey-Global/verity/commit/8896a03d2b856847c92dc577f80944aa50875c16))
* **website:** stop writing a web server access log ([#3802](https://github.com/Heey-Global/verity/issues/3802)) ([bdbe9f3](https://github.com/Heey-Global/verity/commit/bdbe9f3a536129f457c62377858d0618e63a6dfd))


### Performance Improvements

* **backup:** reuse stable hardlinks within each private Git freeze ([#3806](https://github.com/Heey-Global/verity/issues/3806)) ([a07c1e1](https://github.com/Heey-Global/verity/commit/a07c1e16718959df70fcda37b7ff0796f2e73d02))

## [4.142.1](https://github.com/Heey-Global/verity/compare/v4.142.0...v4.142.1) (2026-12-27)


### Bug Fixes

* **egress:** recover failed host registries and verify protected relay connectivity ([#3781](https://github.com/Heey-Global/verity/issues/3781)) ([f49ffe8](https://github.com/Heey-Global/verity/commit/f49ffe838df2df0d0f15fa76bcaa57893fa58541))
* **session:** keep the progress bar on the branch in progress and recover Merge quickly ([#3776](https://github.com/Heey-Global/verity/issues/3776)) ([4065f19](https://github.com/Heey-Global/verity/commit/4065f19ac86a4a9613569e3c5ab6a7ec13b94498))

## [4.142.0](https://github.com/Heey-Global/verity/compare/v4.141.0...v4.142.0) (2026-12-27)


### Features

* **backup:** compress backup pages before encrypting them ([#3774](https://github.com/Heey-Global/verity/issues/3774)) ([ff400f6](https://github.com/Heey-Global/verity/commit/ff400f61e52c792fec143a07f8ffaea31c6fcb5f))


### Bug Fixes

* **backup:** estimate the space a backup really needs ([#3775](https://github.com/Heey-Global/verity/issues/3775)) ([3918796](https://github.com/Heey-Global/verity/commit/3918796e1b5f9c4e392688702707d996b8c1f517))
* **backup:** keep backing up when a file has an unusual name ([#3771](https://github.com/Heey-Global/verity/issues/3771)) ([349bc5f](https://github.com/Heey-Global/verity/commit/349bc5fb1c6dfbaf138ff94653cc63ded4977764))
* **deps:** update gvisor runtime to v20261224 ([#3773](https://github.com/Heey-Global/verity/issues/3773)) ([6410233](https://github.com/Heey-Global/verity/commit/641023338cb093a511ba3c13d7187106c76bcfbf))
* **sandbox:** recover protected cold wakes after direct refresh failures ([#3768](https://github.com/Heey-Global/verity/issues/3768)) ([8fba89f](https://github.com/Heey-Global/verity/commit/8fba89fcaf29018a799ff1bec2fedab5c446b7e7))
* **sandbox:** review additional repositories of a session in the sandbox ([#3765](https://github.com/Heey-Global/verity/issues/3765)) ([8c626c4](https://github.com/Heey-Global/verity/commit/8c626c467953ee07a028ecae5239802f7bfee9e3))
* **server:** load the local network block next to newer firewall tables ([#3770](https://github.com/Heey-Global/verity/issues/3770)) ([1031c36](https://github.com/Heey-Global/verity/commit/1031c36666d1925a2b4c3654f78af89cd8e63b0a))

## [4.141.0](https://github.com/Heey-Global/verity/compare/v4.140.0...v4.141.0) (2026-12-26)


### Features

* **backup:** activate compact V2 backups across installations ([#3756](https://github.com/Heey-Global/verity/issues/3756)) ([fb44257](https://github.com/Heey-Global/verity/commit/fb442574424122f8ec8d5e7a3492fe7bcd19b156))
* **backup:** capture compact snapshots against frozen Git indexes ([#3738](https://github.com/Heey-Global/verity/issues/3738)) ([b7513c0](https://github.com/Heey-Global/verity/commit/b7513c04fc34a217831c7848599c760b7d28b0da))
* **backup:** check compact backup space by filesystem before Git staging ([#3740](https://github.com/Heey-Global/verity/issues/3740)) ([2cebc86](https://github.com/Heey-Global/verity/commit/2cebc86c76089b192b4675210a63b57e17db83a2))
* **backup:** isolate checkout failures and retain incomplete snapshots for recovery ([#3739](https://github.com/Heey-Global/verity/issues/3739)) ([b5c55da](https://github.com/Heey-Global/verity/commit/b5c55daf365ffedb7880c18d2dcb620251d898cf))
* **backup:** isolate signed V2 snapshots and stream encrypted pages ([#3736](https://github.com/Heey-Global/verity/issues/3736)) ([6a66706](https://github.com/Heey-Global/verity/commit/6a667060396541e4683f0a872b849449d18a667b))
* **backup:** keep encrypted remote copies in Verity Backup ([#3760](https://github.com/Heey-Global/verity/issues/3760)) ([77c952e](https://github.com/Heey-Global/verity/commit/77c952eca7a334dcb25764304c8f25a0b336146e))
* **backup:** prepare versioned compact recovery for installer and disposable probes ([#3746](https://github.com/Heey-Global/verity/issues/3746)) ([b9ee1ab](https://github.com/Heey-Global/verity/commit/b9ee1ab48c11eaacb38ccb205ba8e1f250cd3d4d))
* **backup:** rebuild compact Git worktrees in restore and probe staging ([#3737](https://github.com/Heey-Global/verity/issues/3737)) ([b095684](https://github.com/Heey-Global/verity/commit/b095684f3d0a3c616277f7a390cb93614d2fb99b))
* **backup:** seal the recovery key between app and server ([#3757](https://github.com/Heey-Global/verity/issues/3757)) ([ce9f520](https://github.com/Heey-Global/verity/commit/ce9f52021eedfdde1f3c88bff509d887785dfe39))
* **backup:** show compact capture progress and incomplete projects in settings ([#3743](https://github.com/Heey-Global/verity/issues/3743)) ([e22e168](https://github.com/Heey-Global/verity/commit/e22e1681da442f2b3e0cac408e4f333855cd778d))
* **server:** require approval for local network access from sandboxes ([d1553d7](https://github.com/Heey-Global/verity/commit/d1553d7edc074d9004c64456a865e2d634ff4a47))
* **storage:** alert on unowned checkouts and overdue session deletions ([#3742](https://github.com/Heey-Global/verity/issues/3742)) ([8c7114b](https://github.com/Heey-Global/verity/commit/8c7114bbc1e6fa8a43d730175b80759211dc3902))
* **storage:** free regenerable folders when retiring approved checkouts ([#3745](https://github.com/Heey-Global/verity/issues/3745)) ([972d073](https://github.com/Heey-Global/verity/commit/972d073ddb4e1eb3a643e2780062ce18c92e2d8e))


### Bug Fixes

* **backup:** offer Verity Backup during setup while Uplink is still answering ([#3762](https://github.com/Heey-Global/verity/issues/3762)) ([68c472d](https://github.com/Heey-Global/verity/commit/68c472d3adbf78c75ae055fb14dba5d898fe0d4f))
* **deps:** update agent clis ([#3749](https://github.com/Heey-Global/verity/issues/3749)) ([02547f1](https://github.com/Heey-Global/verity/commit/02547f1f7dacc49edce2e5b7e45ee8c2fff206fd))
* **deps:** update dependency @agentclientprotocol/sdk to v2.16.0 ([#3753](https://github.com/Heey-Global/verity/issues/3753)) ([77e1c8e](https://github.com/Heey-Global/verity/commit/77e1c8ed08680108addf0d89a59d241ff9adf717))
* **deps:** update dependency @noble/curves to v2.5.2 ([#3750](https://github.com/Heey-Global/verity/issues/3750)) ([a0159b3](https://github.com/Heey-Global/verity/commit/a0159b30b6720b97df2bce224f1e16ef1fce401f))
* **deps:** update dependency @noble/post-quantum to v0.8.1 ([#3751](https://github.com/Heey-Global/verity/issues/3751)) ([0ff9e73](https://github.com/Heey-Global/verity/commit/0ff9e73e52d14b9b11e9357ec1988963b2290287))
* **deps:** update dependency minimatch to v11.0.22 ([#3752](https://github.com/Heey-Global/verity/issues/3752)) ([39d7858](https://github.com/Heey-Global/verity/commit/39d7858e1fd4469ca95ea1516de9553b086265e0))
* **deps:** update gvisor runtime to v20261223 ([#3754](https://github.com/Heey-Global/verity/issues/3754)) ([14655a5](https://github.com/Heey-Global/verity/commit/14655a5672e0d6fdb9cec19ba9953af963f663df))
* **mobile:** dismiss the local network notice per server ([#3764](https://github.com/Heey-Global/verity/issues/3764)) ([1f4b699](https://github.com/Heey-Global/verity/commit/1f4b699a95703d36db3d18e6e8322c7a0ed12e52))
* **server:** clean registered Control worktrees and account for their storage ([#3732](https://github.com/Heey-Global/verity/issues/3732)) ([84677cf](https://github.com/Heey-Global/verity/commit/84677cf4b70798f1828c960de661d60a01062fce))
* **storage:** protect checkout ownership and require explicit approval for verified retirement ([#3735](https://github.com/Heey-Global/verity/issues/3735)) ([014e3ff](https://github.com/Heey-Global/verity/commit/014e3ffd704bd24f797f899926042df7d424f875))
* **storage:** refuse oversized purge lists and count unreadable clones ([#3755](https://github.com/Heey-Global/verity/issues/3755)) ([c199d6e](https://github.com/Heey-Global/verity/commit/c199d6ef78553f1556305515058d5ac37c7e6a3d))
* **storage:** release abandoned checkout reservations and move them on restore ([#3744](https://github.com/Heey-Global/verity/issues/3744)) ([1dbf44e](https://github.com/Heey-Global/verity/commit/1dbf44e37fe304f8403cff7e23c1527ad8028173))

## [4.140.0](https://github.com/Heey-Global/verity/compare/v4.139.0...v4.140.0) (2026-12-25)


### Features

* **backup:** start a one-time backup and show retry and storage status ([#3727](https://github.com/Heey-Global/verity/issues/3727)) ([16eeca9](https://github.com/Heey-Global/verity/commit/16eeca9b19b4db5d119fb29fad56cffb51fe1c9c))
* **server:** report overdue deletions and termination blockers in Control ([#3726](https://github.com/Heey-Global/verity/issues/3726)) ([d40a5ea](https://github.com/Heey-Global/verity/commit/d40a5ea333735f2a5cc637377552b2ed1ef4b169))


### Bug Fixes

* **backup:** prevent timeouts and reduce first capture work on large installations ([#3729](https://github.com/Heey-Global/verity/issues/3729)) ([dcd84de](https://github.com/Heey-Global/verity/commit/dcd84debeaa3a91cc6e0dcf3308a6e684fb132a5))
* **deps:** update gvisor runtime to v20261222 ([#3721](https://github.com/Heey-Global/verity/issues/3721)) ([8317ca6](https://github.com/Heey-Global/verity/commit/8317ca64183624a7ee1ea8a92d095eeda8c5e6f9))
* **projects:** allow connecting repositories whose name starts with a dot ([#3723](https://github.com/Heey-Global/verity/issues/3723)) ([cedffe5](https://github.com/Heey-Global/verity/commit/cedffe50503a09a183837a0dabf26ae716788ce8))
* **server:** finish pending deletions after confirmed runner fencing ([#3730](https://github.com/Heey-Global/verity/issues/3730)) ([b8a946a](https://github.com/Heey-Global/verity/commit/b8a946a72a98401eb673edf25d7bc9269a4f3923))

## [4.139.0](https://github.com/Heey-Global/verity/compare/v4.138.2...v4.139.0) (2026-12-25)


### Features

* **server:** correlate checkout ownership and pending deletions in storage diagnostics ([#3713](https://github.com/Heey-Global/verity/issues/3713)) ([338692a](https://github.com/Heey-Global/verity/commit/338692a917d3fbc1a6a05fe97590db92ff2bcc67))


### Bug Fixes

* **backup:** report why scheduled and pre-update captures fail ([#3712](https://github.com/Heey-Global/verity/issues/3712)) ([054b2f5](https://github.com/Heey-Global/verity/commit/054b2f5aa7df7f39d862262538b4a7131e7e4866))
* **deps:** update dependency @agentclientprotocol/claude-agent-acp to v0.119.0 ([#3719](https://github.com/Heey-Global/verity/issues/3719)) ([ba5daec](https://github.com/Heey-Global/verity/commit/ba5daecf95fe315e5bbe12b42c4cb8876eb2c91a))
* **deps:** update dependency @fastify/rate-limit to v11.3.1 ([#3716](https://github.com/Heey-Global/verity/issues/3716)) ([78a5fe5](https://github.com/Heey-Global/verity/commit/78a5fe5b49cbd6ae00bd41b5bb9d0a337be32974))
* **deps:** update dependency expo-server-sdk to v8.1.0 ([#3720](https://github.com/Heey-Global/verity/issues/3720)) ([26762d5](https://github.com/Heey-Global/verity/commit/26762d5a963a88430b97a23d9ec6e2f879a6585e))
* **deps:** update dependency minimatch to v11.0.21 ([#3717](https://github.com/Heey-Global/verity/issues/3717)) ([b93a287](https://github.com/Heey-Global/verity/commit/b93a287c9023d3dc034d67ea82d352051d041daf))
* **server:** retry missed deletion slots without failure backoff and distinguish cleanup blockers ([#3710](https://github.com/Heey-Global/verity/issues/3710)) ([0ea8863](https://github.com/Heey-Global/verity/commit/0ea8863bced65a1ebc1faeca3bf06374c5944b36))

## [4.138.2](https://github.com/Heey-Global/verity/compare/v4.138.1...v4.138.2) (2026-12-24)


### Bug Fixes

* **server:** gate faster inventory on pause load and retain recent host errors ([#3708](https://github.com/Heey-Global/verity/issues/3708)) ([28f7ef4](https://github.com/Heey-Global/verity/commit/28f7ef46353469d5022b33acf3ee4bc62a54d4f6))
* **server:** resume safe session deletions fairly across restarts ([#3706](https://github.com/Heey-Global/verity/issues/3706)) ([ed14505](https://github.com/Heey-Global/verity/commit/ed14505b4fad9a26e602f5de5ebf9f097bd6dd35))

## [4.138.1](https://github.com/Heey-Global/verity/compare/v4.138.0...v4.138.1) (2026-12-24)


### Bug Fixes

* call the project container a sandbox in user-facing text ([#3703](https://github.com/Heey-Global/verity/issues/3703)) ([37997a6](https://github.com/Heey-Global/verity/commit/37997a64e526cfaee01b2915788a00e8482050b1))
* **deploy:** call the host builder the sandbox image builder in installer output ([#3704](https://github.com/Heey-Global/verity/issues/3704)) ([78008d4](https://github.com/Heey-Global/verity/commit/78008d44e0d3460dad3aea624612bb835800d8c6))
* **deps:** update dependency @opencode/cli to v2.6.6 ([#3694](https://github.com/Heey-Global/verity/issues/3694)) ([1d7a98a](https://github.com/Heey-Global/verity/commit/1d7a98aa9f44b9030c380b5cf3071a13e6c22ced))
* **deps:** update dependency age-encryption to v0.4.0 ([#3695](https://github.com/Heey-Global/verity/issues/3695)) ([e7e91e5](https://github.com/Heey-Global/verity/commit/e7e91e5a9f7fc0a069de29aac06f5813aabf2ca8))
* **deps:** update gvisor runtime to v20261221 ([#3696](https://github.com/Heey-Global/verity/issues/3696)) ([826bed4](https://github.com/Heey-Global/verity/commit/826bed417551e187ce9a3bda64f7b96404a9e064))
* **secrets:** ask again instead of refusing a request whose approval expired unused ([#3701](https://github.com/Heey-Global/verity/issues/3701)) ([b4edd2c](https://github.com/Heey-Global/verity/commit/b4edd2c02f62758b1384c59c3a66af345405654f))
* **server:** allow accelerated volume inventory under moderate load ([#3692](https://github.com/Heey-Global/verity/issues/3692)) ([e5ef9fd](https://github.com/Heey-Global/verity/commit/e5ef9fd626765325c9ef25591d84c5e316f57d12))
* **server:** explain preserved dependency holds and shared storage ([#3700](https://github.com/Heey-Global/verity/issues/3700)) ([9aa035f](https://github.com/Heey-Global/verity/commit/9aa035f179219be1e449a22cd985dcae247afc48))
* **server:** recover deferred session cleanup and classify structured runtime logs ([#3699](https://github.com/Heey-Global/verity/issues/3699)) ([64218aa](https://github.com/Heey-Global/verity/commit/64218aa3f85b15c992e4fa3292af609d3c0466fe))
* **server:** resume interrupted runner cache rounds and report blocked attempts ([#3693](https://github.com/Heey-Global/verity/issues/3693)) ([268fe7c](https://github.com/Heey-Global/verity/commit/268fe7ceacc07ed25c743bb6252a9f5727c48f78))

## [4.138.0](https://github.com/Heey-Global/verity/compare/v4.137.0...v4.138.0) (2026-12-23)


### Features

* **models:** add Claude Opus 5.6 and Claude Sonnet 5.6 ([#3690](https://github.com/Heey-Global/verity/issues/3690)) ([9d5856e](https://github.com/Heey-Global/verity/commit/9d5856e279353657d97b61bc819dfffb39ebfb11))


### Bug Fixes

* **agent:** cover public forms and inapplicable items in the go-live check ([#3685](https://github.com/Heey-Global/verity/issues/3685)) ([4f8d1f2](https://github.com/Heey-Global/verity/commit/4f8d1f23b86aac3c2e6a1485bf6ecac9bc46861f))
* **deps:** update dependency @noble/hashes to v2.5.1 ([#3670](https://github.com/Heey-Global/verity/issues/3670)) ([341dd40](https://github.com/Heey-Global/verity/commit/341dd402339b4461f3d80592e71566143f2e1f5c))
* **secrets:** let a session grant cover the next trusted CLI run ([#3686](https://github.com/Heey-Global/verity/issues/3686)) ([eaace23](https://github.com/Heey-Global/verity/commit/eaace232da1c69b39195bd51138bba3632491b28))
* **storage:** continue the data volume inventory after five quiet minutes ([#3684](https://github.com/Heey-Global/verity/issues/3684)) ([c8d4ca0](https://github.com/Heey-Global/verity/commit/c8d4ca05c0fce8dba53a2e54cfa3dbb6b5e659af))
* **storage:** hold quiet continuation behind starts still in flight ([#3688](https://github.com/Heey-Global/verity/issues/3688)) ([418fc9d](https://github.com/Heey-Global/verity/commit/418fc9d6a294bdbe4be60d9836ccad197b64896d))
* **storage:** keep the cause of data volume checkpoint faults in diagnostics ([#3683](https://github.com/Heey-Global/verity/issues/3683)) ([0f823fb](https://github.com/Heey-Global/verity/commit/0f823fbef760e7215c97850464963907e72a92d6))
* **storage:** pause a quiet inventory run on exceptional CPU load or event loop delay ([#3689](https://github.com/Heey-Global/verity/issues/3689)) ([a8aa7fc](https://github.com/Heey-Global/verity/commit/a8aa7fc1974aa0ffb2748962609264a05ea506fe))

## [4.137.0](https://github.com/Heey-Global/verity/compare/v4.136.2...v4.137.0) (2026-12-23)


### Features

* **agent:** add go-live check Skill ([#3676](https://github.com/Heey-Global/verity/issues/3676)) ([5a055eb](https://github.com/Heey-Global/verity/commit/5a055ebd6df35ab792fce257962ac1eba3ebfcdf))
* dev-server start cards answer Deny, Allow once and Allow for this session ([#3678](https://github.com/Heey-Global/verity/issues/3678)) ([51587ef](https://github.com/Heey-Global/verity/commit/51587ef55a741d68b4f921ee39f37fdb2d32f39d))
* keep mockups in the plan and start the code from their review ([#3650](https://github.com/Heey-Global/verity/issues/3650)) ([f03c177](https://github.com/Heey-Global/verity/commit/f03c17757581682e5069481241b7308baf8746ca))
* one access decision bar for secrets, Docker and network requests ([#3658](https://github.com/Heey-Global/verity/issues/3658)) ([a75a93a](https://github.com/Heey-Global/verity/commit/a75a93a8edf9b333f1c058b76eeb1214348e7bc1))
* **review:** show a missing review before merging ([#3659](https://github.com/Heey-Global/verity/issues/3659)) ([26250bf](https://github.com/Heey-Global/verity/commit/26250bff68255fc2be0fecd8633709ba762225c9))
* **sandbox:** show update progress and protect running replacements ([#3649](https://github.com/Heey-Global/verity/issues/3649)) ([d0bae69](https://github.com/Heey-Global/verity/commit/d0bae69ab81760460a9647752c6c963b5322c729))
* **storage:** measure session homes no session owns, read-only ([#3661](https://github.com/Heey-Global/verity/issues/3661)) ([935eef1](https://github.com/Heey-Global/verity/commit/935eef10079ea46b3ab675bf1cbb8f34ca56ea53))


### Bug Fixes

* **assistant:** show handoff destination and delivery status ([#3653](https://github.com/Heey-Global/verity/issues/3653)) ([a08adaf](https://github.com/Heey-Global/verity/commit/a08adafabed2abe7a0e4e18866e7f39d4a5a1358))
* **control:** use session model selection and provider accounts ([#3655](https://github.com/Heey-Global/verity/issues/3655)) ([08ead15](https://github.com/Heey-Global/verity/commit/08ead15de24e491c9dd916caf3e32cb4341fa87b))
* **deps:** update agent clis ([#3665](https://github.com/Heey-Global/verity/issues/3665)) ([ae7093e](https://github.com/Heey-Global/verity/commit/ae7093ec134dd58b6c4211d7ea58551baf248226))
* **deps:** update dependency @noble/curves to v2.5.1 ([#3666](https://github.com/Heey-Global/verity/issues/3666)) ([7c8bec2](https://github.com/Heey-Global/verity/commit/7c8bec2ce7614dab478ffa5420c566461051fb99))
* **deps:** update dependency ws to v8.23.4 ([#3667](https://github.com/Heey-Global/verity/issues/3667)) ([fc249dd](https://github.com/Heey-Global/verity/commit/fc249dd9b7cbacb7337b3a4f15853f2d5568a216))
* **docker:** keep no rollback build beside a stopped sandbox's image ([#3657](https://github.com/Heey-Global/verity/issues/3657)) ([0273c26](https://github.com/Heey-Global/verity/commit/0273c26ceeef6b24963c5dfdc59524ef42454169))
* **mobile:** resolve SVG selectors with patched domutils ([#3679](https://github.com/Heey-Global/verity/issues/3679)) ([a83699d](https://github.com/Heey-Global/verity/commit/a83699d0203b6f35166cfe02664434d45e55bd54))
* **sandbox:** split OpenCode provider selection from session homes ([#3672](https://github.com/Heey-Global/verity/issues/3672)) ([4706f11](https://github.com/Heey-Global/verity/commit/4706f11081496f5cf813567399a29bcb14aeebc9))
* **server:** refuse late Implement plan taps and let the agent skip a plan's mockups ([#3656](https://github.com/Heey-Global/verity/issues/3656)) ([eee4da1](https://github.com/Heey-Global/verity/commit/eee4da10f20033e127fc710cc341a352013cd78a))
* **storage:** name when retention releases a dependency tree without an original ([#3652](https://github.com/Heey-Global/verity/issues/3652)) ([43ae09c](https://github.com/Heey-Global/verity/commit/43ae09c823b35c9ef96fd6bc380759c68567f79b))

## [4.136.2](https://github.com/Heey-Global/verity/compare/v4.136.1...v4.136.2) (2026-12-22)


### Bug Fixes

* **deps:** update dependency minimatch to v11.0.19 ([#3608](https://github.com/Heey-Global/verity/issues/3608)) ([9058fe2](https://github.com/Heey-Global/verity/commit/9058fe227d20bdf5eec8eb29f6dfcca398905df6))
* **sandbox:** give the server reviewer its own relay to the egress gateway ([#3646](https://github.com/Heey-Global/verity/issues/3646)) ([010dc45](https://github.com/Heey-Global/verity/commit/010dc45c512b0d1943867df5293a8d86ce35a24e))

## [4.136.1](https://github.com/Heey-Global/verity/compare/v4.136.0...v4.136.1) (2026-12-22)


### Bug Fixes

* **sandbox:** name where the server reviewer's model requests stopped ([#3641](https://github.com/Heey-Global/verity/issues/3641)) ([56e2b74](https://github.com/Heey-Global/verity/commit/56e2b74f6e497cac31fd9e1129b8f81aa33afc61))

## [4.136.0](https://github.com/Heey-Global/verity/compare/v4.135.2...v4.136.0) (2026-12-22)


### Features

* **server:** merge dependency-automation pull requests without a review receipt ([#3637](https://github.com/Heey-Global/verity/issues/3637)) ([1438f44](https://github.com/Heey-Global/verity/commit/1438f44360062e2ba5dfbf512e21289a3f1bee8c))


### Bug Fixes

* **docker:** keep only the newest build of an idle devcontainer repository ([#3636](https://github.com/Heey-Global/verity/issues/3636)) ([512159b](https://github.com/Heey-Global/verity/commit/512159b327e96c810e9efb68e9cfcd3e8745a49d))
* **sandbox:** name why the server reviewer CLI stopped ([#3639](https://github.com/Heey-Global/verity/issues/3639)) ([9f8cf16](https://github.com/Heey-Global/verity/commit/9f8cf163000cea414e58254fd51ad51c5f55f86b))

## [4.135.2](https://github.com/Heey-Global/verity/compare/v4.135.1...v4.135.2) (2026-12-21)


### Bug Fixes

* **server:** apply built sandbox images instead of re-queuing and deferring them ([#3631](https://github.com/Heey-Global/verity/issues/3631)) ([52fdf6c](https://github.com/Heey-Global/verity/commit/52fdf6c1d96f0e98bcffc77f99627567f4403c3c))
* **server:** run review steps from the Server's agent-seed and probe gateway sockets as the forwarder ([#3630](https://github.com/Heey-Global/verity/issues/3630)) ([0f66817](https://github.com/Heey-Global/verity/commit/0f66817396549d1c1ca9bb8e764bf51a6e4316d3))
* **storage:** count covered rounds and name cache helper retention refusals ([#3629](https://github.com/Heey-Global/verity/issues/3629)) ([5e7c3ca](https://github.com/Heey-Global/verity/commit/5e7c3cad9e59b7c643268709555c68fd7842c68f))

## [4.135.1](https://github.com/Heey-Global/verity/compare/v4.135.0...v4.135.1) (2026-12-21)


### Bug Fixes

* **server:** read the review clone as its owner and let a person pass a failed review ([#3624](https://github.com/Heey-Global/verity/issues/3624)) ([056d9a4](https://github.com/Heey-Global/verity/commit/056d9a4055b9deba3532d7469fac65fbe1c98972))

## [4.135.0](https://github.com/Heey-Global/verity/compare/v4.134.0...v4.135.0) (2026-12-21)


### Features

* **server:** require a Server review receipt for pushes and merges ([#3622](https://github.com/Heey-Global/verity/issues/3622)) ([491a2cc](https://github.com/Heey-Global/verity/commit/491a2cc04f35068ebcdbfa9df8f5e48982f2e283))


### Bug Fixes

* **server:** keep the review in the sandbox of a project without a code host ([#3619](https://github.com/Heey-Global/verity/issues/3619)) ([f4e97ff](https://github.com/Heey-Global/verity/commit/f4e97ff042bde1f21dfd01c8480bc53090a3d143))

## [4.134.0](https://github.com/Heey-Global/verity/compare/v4.133.0...v4.134.0) (2026-12-21)


### Features

* **mobile:** show session progress in one bar above the composer ([#3598](https://github.com/Heey-Global/verity/issues/3598)) ([9ff31af](https://github.com/Heey-Global/verity/commit/9ff31afc3e011c6e02521bd6a5fe8a97c5ae9682))
* **mobile:** show the server code review and decide it with Face ID ([#3616](https://github.com/Heey-Global/verity/issues/3616)) ([a170b2c](https://github.com/Heey-Global/verity/commit/a170b2c870b80161fea4eb5bbc68ed60eaa39999))
* **server:** let a person decide a code review that waits for them ([#3613](https://github.com/Heey-Global/verity/issues/3613)) ([ee9a854](https://github.com/Heey-Global/verity/commit/ee9a8543d47465570da8669fde7076ac58d87875))
* **server:** review branches on the server with receipts and rounds ([#3601](https://github.com/Heey-Global/verity/issues/3601)) ([700aeee](https://github.com/Heey-Global/verity/commit/700aeee60929786cf76304f63f0ed45fd6c568b3))
* **server:** run code reviews in isolated containers ([#3600](https://github.com/Heey-Global/verity/issues/3600)) ([2dfdf3a](https://github.com/Heey-Global/verity/commit/2dfdf3ad20178013ac66ed6a51cd4f04f6b07003))
* **storage:** track cleanup progress, inventory growth and estimated build shortfalls ([#3583](https://github.com/Heey-Global/verity/issues/3583)) ([626655f](https://github.com/Heey-Global/verity/commit/626655f2a08a7889220b87c5866f048dcf813178))
* **store:** record code review receipts ([#3599](https://github.com/Heey-Global/verity/issues/3599)) ([56d921c](https://github.com/Heey-Global/verity/commit/56d921cf9e315cd7bba8a5c966e003bf34a71cd6))


### Bug Fixes

* **agent-seed:** take secret-scan allowlists from the default branch ([#3580](https://github.com/Heey-Global/verity/issues/3580)) ([787449a](https://github.com/Heey-Global/verity/commit/787449ae2232775ec9b33a92843db440995d797f))
* **assistant:** keep handoff approvals in the Verity panel ([#3597](https://github.com/Heey-Global/verity/issues/3597)) ([fffe3d3](https://github.com/Heey-Global/verity/commit/fffe3d35e680990d40182789d2f5aa22975bcede))
* **ci:** run the secret-scan suites against the real gitleaks ([#3582](https://github.com/Heey-Global/verity/issues/3582)) ([f022012](https://github.com/Heey-Global/verity/commit/f022012b6e2548935a02ed387b86408c198b5e0b))
* **deps:** update agent clis ([#3590](https://github.com/Heey-Global/verity/issues/3590)) ([480c88a](https://github.com/Heey-Global/verity/commit/480c88aa614e4ccbd58715287653ce8ac5efb465))
* **deps:** update agent clis ([#3606](https://github.com/Heey-Global/verity/issues/3606)) ([fd78b65](https://github.com/Heey-Global/verity/commit/fd78b65d91608ec503cba81e3a49a5dfa752a671))
* **deps:** update dependency @devcontainers/cli to v0.93.0 ([#3592](https://github.com/Heey-Global/verity/issues/3592)) ([938f0c0](https://github.com/Heey-Global/verity/commit/938f0c09f1d9039290489b3b4104ca5cd4c011eb))
* **deps:** update dependency @modelcontextprotocol/ext-apps to v2.2.0 ([#3593](https://github.com/Heey-Global/verity/issues/3593)) ([f80bf52](https://github.com/Heey-Global/verity/commit/f80bf5244445845f86aa547496dca114e29f22d3))
* **deps:** update dependency kysely to v0.29.10 ([#3607](https://github.com/Heey-Global/verity/issues/3607)) ([d78f138](https://github.com/Heey-Global/verity/commit/d78f13876d6aeee553bd849c21151e68923c2ffc))
* **deps:** update dependency sanitize-html to v2.19.0 ([#3594](https://github.com/Heey-Global/verity/issues/3594)) ([016874d](https://github.com/Heey-Global/verity/commit/016874da49bf30c73076180f5a002284dc29c76b))
* **deps:** update dependency ws to v8.23.3 ([#3591](https://github.com/Heey-Global/verity/issues/3591)) ([39ff750](https://github.com/Heey-Global/verity/commit/39ff750c11add79cb9126e6abd5022c823bf4d46))
* **deps:** update gvisor runtime to v20261214 ([#3595](https://github.com/Heey-Global/verity/issues/3595)) ([04142df](https://github.com/Heey-Global/verity/commit/04142df1e515e49dec86ca100c9886996ae2b6ca))
* **deps:** update matrix-rust-sdk to v0.21.0 ([#3610](https://github.com/Heey-Global/verity/issues/3610)) ([587b4a3](https://github.com/Heey-Global/verity/commit/587b4a38af47d67e986bd92ba293717fe1b4a203))
* **deps:** wait while central dependency preparation makes progress ([#3575](https://github.com/Heey-Global/verity/issues/3575)) ([50b3033](https://github.com/Heey-Global/verity/commit/50b3033978928601ad4bdead0d8ebfe54d139791))
* **docker:** stop absent and failed projects from pinning their last image ([#3617](https://github.com/Heey-Global/verity/issues/3617)) ([08edd1c](https://github.com/Heey-Global/verity/commit/08edd1c43d6879fdcbfb5cf82b964a969be81a25))
* **projects:** delete projects for good, with their knowledge and data ([#3569](https://github.com/Heey-Global/verity/issues/3569)) ([72f7cfa](https://github.com/Heey-Global/verity/commit/72f7cfaf249d778c8ab98a3ed1a8eb42784e379b))
* **renovate:** release every security update ([#3581](https://github.com/Heey-Global/verity/issues/3581)) ([8bbd4a3](https://github.com/Heey-Global/verity/commit/8bbd4a3c7e5ce413c2591545adc767269606ef00))
* **sandbox:** finish a session home deletion that an earlier attempt handed to the agent ([#3614](https://github.com/Heey-Global/verity/issues/3614)) ([d8efae6](https://github.com/Heey-Global/verity/commit/d8efae69247394a38a1d86b9f46143c86bc114e0))
* **sandbox:** update sleeping project containers ([#3578](https://github.com/Heey-Global/verity/issues/3578)) ([4e62d26](https://github.com/Heey-Global/verity/commit/4e62d26b0aed58e31311a3a495c1347608f392ac))
* **server:** log a relay reconcile failure during the startup handoff once ([#3574](https://github.com/Heey-Global/verity/issues/3574)) ([3d99a3f](https://github.com/Heey-Global/verity/commit/3d99a3fbb58f3778f75ec23c0b9ca1b5b81667da))


### Performance Improvements

* **server:** reuse one query container per sleeping project for git reads ([#3576](https://github.com/Heey-Global/verity/issues/3576)) ([5c81b09](https://github.com/Heey-Global/verity/commit/5c81b09e5cb3be97efc01bf0ab50ad04aee47aea))

## [4.133.0](https://github.com/Heey-Global/verity/compare/v4.132.1...v4.133.0) (2026-12-19)


### Features

* **devices:** recognise a re-paired installation and lapse unused pairings ([#3543](https://github.com/Heey-Global/verity/issues/3543)) ([c6b359c](https://github.com/Heey-Global/verity/commit/c6b359c4debae60bd7bb19aae2fa8e1da0f2942c))
* **knowledge:** protect Wiki records, resolve conflicts in the app and keep maintenance running ([#3557](https://github.com/Heey-Global/verity/issues/3557)) ([642310a](https://github.com/Heey-Global/verity/commit/642310aed753b8e5f6bd177d6f3b4e4f787615f9))
* **knowledge:** search project knowledge and cite sources in agents, the assistant and live meetings ([#3558](https://github.com/Heey-Global/verity/issues/3558)) ([d9816c1](https://github.com/Heey-Global/verity/commit/d9816c152386f960c89e5cf44033bff37eeeebcd))
* **secrets:** support sandbox builds without Doppler and test the built-in Safe ([#3539](https://github.com/Heey-Global/verity/issues/3539)) ([e0cdda7](https://github.com/Heey-Global/verity/commit/e0cdda7de5dc81cbfd2ef91f8ef2269eb2cd904f))
* **storage:** resume storage scans and explain growth, cleanup and reserve pressure ([#3540](https://github.com/Heey-Global/verity/issues/3540)) ([e04f841](https://github.com/Heey-Global/verity/commit/e04f841b1c73cd3507e56263ecab2d94face7fff))


### Bug Fixes

* **auth:** keep valid device tokens and stop duplicate device entries ([#3542](https://github.com/Heey-Global/verity/issues/3542)) ([0d4a5f3](https://github.com/Heey-Global/verity/commit/0d4a5f37d727275658f46f62d478f3e2d7d99939))
* **ci:** restore the standby helper when testing older release candidates ([#3536](https://github.com/Heey-Global/verity/issues/3536)) ([142bdbf](https://github.com/Heey-Global/verity/commit/142bdbf04b8adb90c73971678af89c49816dbcce))
* **deps:** ask for a release-age exception once per central preparation ([#3535](https://github.com/Heey-Global/verity/issues/3535)) ([420c6f4](https://github.com/Heey-Global/verity/commit/420c6f4f62b2efe257616b23e0748de65bf37ff5))
* **deps:** update dependency @anthropic-ai/claude-code to v2.1.347 ([#3552](https://github.com/Heey-Global/verity/issues/3552)) ([531127f](https://github.com/Heey-Global/verity/commit/531127f33040a2a170d3899148fdb3fb26816635))
* **deps:** update dependency fastify to v5.12.10 ([#3564](https://github.com/Heey-Global/verity/issues/3564)) ([55c7341](https://github.com/Heey-Global/verity/commit/55c7341eaa133b0d118534332b857f142748c68b))
* **deps:** update dependency sigstore to v5.0.3 ([#3565](https://github.com/Heey-Global/verity/issues/3565)) ([e36e7af](https://github.com/Heey-Global/verity/commit/e36e7afa23842920bff7ed17272830bf48c62eff))
* **knowledge:** transcribe chat images on managed installs, keep binaries out of the Wiki and retire the database library routes ([#3560](https://github.com/Heey-Global/verity/issues/3560)) ([e5bb319](https://github.com/Heey-Global/verity/commit/e5bb3192d42c4e429526a479d4b91dea62d250eb))
* **meetings:** report a refused knowledge binding and keep waiting for an unsynced meeting ([#3559](https://github.com/Heey-Global/verity/issues/3559)) ([79fcc9d](https://github.com/Heey-Global/verity/commit/79fcc9d12f2c3b2779bc791aee0e527cfa2afd45))
* **planning:** unblock approved implementations and move answered plans into chat ([#3567](https://github.com/Heey-Global/verity/issues/3567)) ([a62b2e2](https://github.com/Heey-Global/verity/commit/a62b2e2ab3f6cce4a103c68b34153bad75d26493))
* **updater:** preserve fresh standby acknowledgements in the live release test ([#3534](https://github.com/Heey-Global/verity/issues/3534)) ([d3ed1cd](https://github.com/Heey-Global/verity/commit/d3ed1cd18645629fe1da5e8beb48c3d93efc536b))
* **updater:** wait for the drift fixture's reconcile and show the probed Server on rollback ([#3554](https://github.com/Heey-Global/verity/issues/3554)) ([d35b7d1](https://github.com/Heey-Global/verity/commit/d35b7d1875b0de0d0acef674d07d57b48dc36e41))

## [4.132.1](https://github.com/Heey-Global/verity/compare/v4.132.0...v4.132.1) (2026-12-17)


### Bug Fixes

* **deps:** update dependency @modelcontextprotocol/ext-apps to v2.1.0 ([#3530](https://github.com/Heey-Global/verity/issues/3530)) ([f79785f](https://github.com/Heey-Global/verity/commit/f79785faf94dbc13b9311436a0d3f2bb7fb8725c))
* **egress:** shorten protected build daemon socket paths ([#3523](https://github.com/Heey-Global/verity/issues/3523)) ([5da1fbb](https://github.com/Heey-Global/verity/commit/5da1fbb0a0fec773c1622c892f9cf562dccda3d8))
* **storage:** resume interrupted sweeps and report incomplete measurements ([#3526](https://github.com/Heey-Global/verity/issues/3526)) ([a85e216](https://github.com/Heey-Global/verity/commit/a85e21616ec6918168ebf4411d50feb3b03017e9))
* **updater:** recover interrupted server and seed cleanup and retain diagnostics ([#3522](https://github.com/Heey-Global/verity/issues/3522)) ([0c6b40b](https://github.com/Heey-Global/verity/commit/0c6b40bc1a6bee4e5f7369e5735869b7209c0d61))
* **updater:** recover managed servers after restarts during updates ([#3531](https://github.com/Heey-Global/verity/issues/3531)) ([d28269e](https://github.com/Heey-Global/verity/commit/d28269e97c69047d4111b35334b12d37e7f215aa))

## [4.132.0](https://github.com/Heey-Global/verity/compare/v4.131.2...v4.132.0) (2026-12-16)


### Features

* **mobile:** one readable approval card for every request ([#3507](https://github.com/Heey-Global/verity/issues/3507)) ([06cf700](https://github.com/Heey-Global/verity/commit/06cf700b227c24dade512768719e13c3994f36e5))
* **network:** approve sandbox destinations and resume sessions ([#3497](https://github.com/Heey-Global/verity/issues/3497)) ([41d043e](https://github.com/Heey-Global/verity/commit/41d043ed488885e53e55301106bdf1920f7ed7f1))
* **sessions:** inherit linked models and make plans easier to read and copy ([#3517](https://github.com/Heey-Global/verity/issues/3517)) ([30a1771](https://github.com/Heey-Global/verity/commit/30a1771fb7715025221c50e0b8c74428dd31f55b))


### Bug Fixes

* avoid duplicate package checks and guard post-merge cleanup ([#3519](https://github.com/Heey-Global/verity/issues/3519)) ([00fc383](https://github.com/Heey-Global/verity/commit/00fc383d5449be901f13b81fcdd86bde51943823))
* **backup:** handle PostgreSQL snapshot connection loss ([#3510](https://github.com/Heey-Global/verity/issues/3510)) ([9ef64af](https://github.com/Heey-Global/verity/commit/9ef64afd0977c1da395d7ee0ae209fc8770517ba))
* **deps:** update dependency @fastify/compress to v9.4.2 ([#3516](https://github.com/Heey-Global/verity/issues/3516)) ([fd3d525](https://github.com/Heey-Global/verity/commit/fd3d5253accc0f3af752467b18e98376cb96cc2f))
* **deps:** update dependency minimatch to v11.0.13 ([#3515](https://github.com/Heey-Global/verity/issues/3515)) ([41f9545](https://github.com/Heey-Global/verity/commit/41f9545869e40661725a12857548b33a293f6fb7))
* **mobile:** clarify credential access and unify approval cards ([#3518](https://github.com/Heey-Global/verity/issues/3518)) ([ff6b647](https://github.com/Heey-Global/verity/commit/ff6b647c0bee884272e374db465f2d8fc8593d04))
* **storage:** preserve dependency comparisons across inventory rotation ([#3514](https://github.com/Heey-Global/verity/issues/3514)) ([1f3a1b2](https://github.com/Heey-Global/verity/commit/1f3a1b2757e35c752b72bfbe1a918dae44b48f47))
* **storage:** reclaim under low disk and name the cause of refused rebuilds ([#3512](https://github.com/Heey-Global/verity/issues/3512)) ([aca47a5](https://github.com/Heey-Global/verity/commit/aca47a58adebe1eac1ca20962be03dd21709f83e))

## [4.131.2](https://github.com/Heey-Global/verity/compare/v4.131.1...v4.131.2) (2026-12-15)


### Bug Fixes

* **deps:** update agent clis ([#3494](https://github.com/Heey-Global/verity/issues/3494)) ([f159a67](https://github.com/Heey-Global/verity/commit/f159a671349fdc314b2fcac845c547fc21b7eeb2))
* **deps:** update dependency @agentclientprotocol/sdk to v2.14.0 ([#3482](https://github.com/Heey-Global/verity/issues/3482)) ([89c5d70](https://github.com/Heey-Global/verity/commit/89c5d70ee8486d3907fe31a1f3459d051ec96c6f))
* **deps:** update dependency @agentclientprotocol/sdk to v2.15.0 ([#3502](https://github.com/Heey-Global/verity/issues/3502)) ([6dc6fb6](https://github.com/Heey-Global/verity/commit/6dc6fb6b2264a2975c66ea628133eaad7b9ae99a))
* **deps:** update dependency fastify to v5.12.9 ([#3500](https://github.com/Heey-Global/verity/issues/3500)) ([8fc6b9e](https://github.com/Heey-Global/verity/commit/8fc6b9e3ba229f34442459195cf9e773bc1e8049))
* **storage:** admit builds and dependency installs for measured growth ([#3499](https://github.com/Heey-Global/verity/issues/3499)) ([2e90a9d](https://github.com/Heey-Global/verity/commit/2e90a9d8567566f87d2eb2bbe1d4f602797d9f9e))

## [4.131.1](https://github.com/Heey-Global/verity/compare/v4.131.0...v4.131.1) (2026-12-14)


### Bug Fixes

* **chat:** open file links directly ([#3489](https://github.com/Heey-Global/verity/issues/3489)) ([63b044b](https://github.com/Heey-Global/verity/commit/63b044ba9d2d14e1aff9575d46f0968f2edc57dd))
* **deps:** update agent clis ([#3481](https://github.com/Heey-Global/verity/issues/3481)) ([9c0d46f](https://github.com/Heey-Global/verity/commit/9c0d46f18957a34b8d1a2e5cd632b27c11c9d3a7))
* **deps:** update gvisor runtime to release-20261207.3 ([#3483](https://github.com/Heey-Global/verity/issues/3483)) ([20a454a](https://github.com/Heey-Global/verity/commit/20a454abfee29d7ce48b56194d16a2fb79e5e852))
* **egress:** classify direct refresh failures in the host journal ([#3488](https://github.com/Heey-Global/verity/issues/3488)) ([9eef305](https://github.com/Heey-Global/verity/commit/9eef30545defb7dc38d4d0179de4d8fb87b4c01e))
* **mobile:** start project sessions in the split pane on wide screens ([#3487](https://github.com/Heey-Global/verity/issues/3487)) ([7ad617b](https://github.com/Heey-Global/verity/commit/7ad617bd69ef4ab4c26cb6b51261d0b4722b7bac))

## [4.131.0](https://github.com/Heey-Global/verity/compare/v4.130.0...v4.131.0) (2026-12-13)


### Features

* **mobile:** approve protected secrets with Face ID ([#3459](https://github.com/Heey-Global/verity/issues/3459)) ([a81921e](https://github.com/Heey-Global/verity/commit/a81921e70922cfe511f7e8202ed1e6d3d7021c25))
* **mobile:** catch tokens pasted into a meeting's notes and questions ([#3474](https://github.com/Heey-Global/verity/issues/3474)) ([3e2e8b0](https://github.com/Heey-Global/verity/commit/3e2e8b045979fd746e5d4a1304ef35ee92cc0586))
* **mobile:** catch tokens pasted into the chat before the agent sees them ([#3472](https://github.com/Heey-Global/verity/issues/3472)) ([fb9a411](https://github.com/Heey-Global/verity/commit/fb9a4111fa219471616327d46c7d0fffd9456681))
* **opencode:** choose models per provider in one unified OpenCode flow ([#3461](https://github.com/Heey-Global/verity/issues/3461)) ([1c7ab79](https://github.com/Heey-Global/verity/commit/1c7ab794bc7ac216c63861bae8822560f5c88a8c))
* **safe:** set up a trap secret per project and trip it on the attempt ([#3471](https://github.com/Heey-Global/verity/issues/3471)) ([5db8fd5](https://github.com/Heey-Global/verity/commit/5db8fd51c0f77f2f0c897f8a450cfc7a331d2850))
* **server:** carry device-signed approvals for protected secrets ([#3453](https://github.com/Heey-Global/verity/issues/3453)) ([1b974e3](https://github.com/Heey-Global/verity/commit/1b974e3df5351b1670e1e229f1b9d6c971c8f698))
* **server:** one device-signed approval covers a dev server's restarts for 12 hours ([#3458](https://github.com/Heey-Global/verity/issues/3458)) ([2b8407a](https://github.com/Heey-Global/verity/commit/2b8407a02c4f86e3ca37a16a2cd00b3cc1859847))
* **server:** run trusted CLI commands with device-signed approvals ([#3457](https://github.com/Heey-Global/verity/issues/3457)) ([9c8906f](https://github.com/Heey-Global/verity/commit/9c8906f08c39d907d5b1bb27e63b0400b0a5ca3c))
* switch on secret protection and replace protected values with Face ID ([#3462](https://github.com/Heey-Global/verity/issues/3462)) ([b39dcd8](https://github.com/Heey-Global/verity/commit/b39dcd84b35f47856af33ed3613df4f20512c28d))


### Bug Fixes

* **deps:** update agent clis ([#3469](https://github.com/Heey-Global/verity/issues/3469)) ([4337fa7](https://github.com/Heey-Global/verity/commit/4337fa71dc4917c5a1e07df77d8fb31680fa5bf3))
* **deps:** update dependency @expo-google-fonts/inter to v0.4.3 ([#3465](https://github.com/Heey-Global/verity/issues/3465)) ([6b9b66f](https://github.com/Heey-Global/verity/commit/6b9b66f5d0182599160c2421a83782b4025d2590))
* **deps:** update dependency sigstore to v5.0.2 ([#3466](https://github.com/Heey-Global/verity/issues/3466)) ([0f46b8a](https://github.com/Heey-Global/verity/commit/0f46b8ab9e20f19c5b7dc007496603f9f37bfb1e))
* **deps:** update dependency ws to v8.23.2 ([#3467](https://github.com/Heey-Global/verity/issues/3467)) ([fe3f24a](https://github.com/Heey-Global/verity/commit/fe3f24a2cc0d644554c7c25af9c53669f08f42d0))
* **deps:** update gvisor runtime to v20261207 ([#3448](https://github.com/Heey-Global/verity/issues/3448)) ([df527c5](https://github.com/Heey-Global/verity/commit/df527c52ba35687ae93fe664ebac1eab12d52f9d))
* **egress:** correlate host refusals and tolerate slow network cleanup ([#3473](https://github.com/Heey-Global/verity/issues/3473)) ([738225c](https://github.com/Heey-Global/verity/commit/738225cb7b7e16a197511682661978c950533841))

## [4.130.0](https://github.com/Heey-Global/verity/compare/v4.129.1...v4.130.0) (2026-12-12)


### Features

* **mobile:** add hardware-backed Secret Safe approval signing ([#3428](https://github.com/Heey-Global/verity/issues/3428)) ([85221cd](https://github.com/Heey-Global/verity/commit/85221cd35789fc6551c375d58b55b4ee9b85cf30))
* **mobile:** set up and add Secret Safe approval devices ([#3433](https://github.com/Heey-Global/verity/issues/3433)) ([927ef0d](https://github.com/Heey-Global/verity/commit/927ef0df64782e31b181dc8cbc42f1b844589906))
* **opencode:** support personal and shared providers with turn authorization ([#3451](https://github.com/Heey-Global/verity/issues/3451)) ([df626e9](https://github.com/Heey-Global/verity/commit/df626e95649483b0f8ed20eaa0b258e4ef394c14))
* **secret-contracts:** add devices by comparing six digits (ADR 0038) ([#3431](https://github.com/Heey-Global/verity/issues/3431)) ([50a43b4](https://github.com/Heey-Global/verity/commit/50a43b423d2188c7116cadfa155289b839e018e9))
* **server:** expose Safe approval devices and security alerts ([#3427](https://github.com/Heey-Global/verity/issues/3427)) ([a7f33a3](https://github.com/Heey-Global/verity/commit/a7f33a355e38ebc08eeffef7fbe917340cb5caef))
* **server:** follow a GitHub repository that was deleted and recreated under the same name ([#3419](https://github.com/Heey-Global/verity/issues/3419)) ([49ab081](https://github.com/Heey-Global/verity/commit/49ab081df092a7bf051bc7178b4314dcba09e98a))
* **server:** relay requests to add a Safe approval device ([#3432](https://github.com/Heey-Global/verity/issues/3432)) ([c9eb647](https://github.com/Heey-Global/verity/commit/c9eb647011fe9a08a5373e0e7738ef914d744702))
* **vault:** enforce project emergency stops and canary alerts ([#3423](https://github.com/Heey-Global/verity/issues/3423)) ([674ce22](https://github.com/Heey-Global/verity/commit/674ce22619eb71e984459a4a9b947d2a2223ccc4))
* **vault:** enforce signed approvals for protected secrets ([#3422](https://github.com/Heey-Global/verity/issues/3422)) ([c5fb042](https://github.com/Heey-Global/verity/commit/c5fb0427a40fe02b07e2567621e77719b1114adc))
* **vault:** prepare signed managed releases and secret protection routes ([#3426](https://github.com/Heey-Global/verity/issues/3426)) ([f8b12c2](https://github.com/Heey-Global/verity/commit/f8b12c22ebf6d0458f332aaad874fd2028fe5c99))


### Bug Fixes

* **dependencies:** release capacity leases whose sandbox generation ended ([#3450](https://github.com/Heey-Global/verity/issues/3450)) ([8b25801](https://github.com/Heey-Global/verity/commit/8b25801a0c5fadd9d73098327d30e49cda70fce5))
* **deps:** update agent clis ([#3439](https://github.com/Heey-Global/verity/issues/3439)) ([074312b](https://github.com/Heey-Global/verity/commit/074312b1b9bdcae5eb6490ba3c858d0b2596f1b6))
* **deps:** update dependency @agentclientprotocol/sdk to v2.13.2 ([#3444](https://github.com/Heey-Global/verity/issues/3444)) ([bbbd467](https://github.com/Heey-Global/verity/commit/bbbd46745ce8fcb1122e3a6bf19879cb308578a5))
* **deps:** update dependency @noble/ciphers to v2.5.0 ([#3445](https://github.com/Heey-Global/verity/issues/3445)) ([f02b0c9](https://github.com/Heey-Global/verity/commit/f02b0c9f06164f8edb719983f214c471ddf13f0c))
* **deps:** update dependency @noble/post-quantum to v0.7.1 ([#3410](https://github.com/Heey-Global/verity/issues/3410)) ([dd65cc9](https://github.com/Heey-Global/verity/commit/dd65cc914c22eb226f73519b67fab195108b8bd5))
* **deps:** update dependency @noble/post-quantum to v0.8.0 ([#3446](https://github.com/Heey-Global/verity/issues/3446)) ([9d2fc31](https://github.com/Heey-Global/verity/commit/9d2fc3181d4b54f5ed4e6b4c705dd03146371458))
* **deps:** update dependency fflate to v0.8.4 ([#3440](https://github.com/Heey-Global/verity/issues/3440)) ([f655503](https://github.com/Heey-Global/verity/commit/f655503dece3b8d7af9ac559a9c6ce3d9a2bfcc4))
* **deps:** update dependency minimatch to v11.0.12 ([#3441](https://github.com/Heey-Global/verity/issues/3441)) ([a4f0806](https://github.com/Heey-Global/verity/commit/a4f0806de836facd4fd8d19b5d3220e8ed8d9286))
* **relay:** allow slow repository checkouts to finish ([#3430](https://github.com/Heey-Global/verity/issues/3430)) ([5cee1b6](https://github.com/Heey-Global/verity/commit/5cee1b6cf580b7111ebfac343b7240cd0d31e8d6))
* **runner:** rebuild the bundled worker for @agentclientprotocol/sdk 2.13.2 ([#3452](https://github.com/Heey-Global/verity/issues/3452)) ([90dc196](https://github.com/Heey-Global/verity/commit/90dc1964adf151939059abfc714b81307f11e762))
* **vault:** require protection support for built-in delivery ([#3424](https://github.com/Heey-Global/verity/issues/3424)) ([b716885](https://github.com/Heey-Global/verity/commit/b716885aad52ba9cb2aacd3ddcb9d600d5f33d5e))
* **vault:** wipe temporary X-Wing seed copies during public key derivation ([#3425](https://github.com/Heey-Global/verity/issues/3425)) ([80f09c4](https://github.com/Heey-Global/verity/commit/80f09c47b5287723100c652fd48979a50c63752d))

## [4.129.1](https://github.com/Heey-Global/verity/compare/v4.129.0...v4.129.1) (2026-12-10)


### Bug Fixes

* **deps:** update dependency @noble/curves to v2.5.0 ([#3408](https://github.com/Heey-Global/verity/issues/3408)) ([ef5edb0](https://github.com/Heey-Global/verity/commit/ef5edb0212ba6fe9a27a392fb22975ba6bc2784b))
* **secrets:** recover detached approval delivery warnings ([#3418](https://github.com/Heey-Global/verity/issues/3418)) ([bd9c709](https://github.com/Heey-Global/verity/commit/bd9c70987b6e30f684a7d045faa0bafa8eb17659))
* **server:** report why GitHub refuses a link target instead of "authentication unavailable" ([#3417](https://github.com/Heey-Global/verity/issues/3417)) ([182cfcf](https://github.com/Heey-Global/verity/commit/182cfcf8f8a9c58db3775d0033d09f3370412294))

## [4.129.0](https://github.com/Heey-Global/verity/compare/v4.128.0...v4.129.0) (2026-12-10)


### Features

* **secret-contracts:** describe device-signed approvals (ADR 0038) ([#3399](https://github.com/Heey-Global/verity/issues/3399)) ([ddd73f4](https://github.com/Heey-Global/verity/commit/ddd73f4218abb1ce481d07968ecd12330202bb1e))
* **vault:** keep a registry of approval devices in the Safe (ADR 0038) ([#3403](https://github.com/Heey-Global/verity/issues/3403)) ([b0d0385](https://github.com/Heey-Global/verity/commit/b0d0385fe76dbbc77264ab17afd1db0f40c9834d))


### Bug Fixes

* **server:** do not fail every turn on an expired server Claude login ([#3411](https://github.com/Heey-Global/verity/issues/3411)) ([9833686](https://github.com/Heey-Global/verity/commit/9833686aaa6debb39e87aa7f5df15eb3493adb03))

## [4.128.0](https://github.com/Heey-Global/verity/compare/v4.127.0...v4.128.0) (2026-12-09)


### Features

* **secrets:** deliver plaintext only by its own single-use approval ([#3393](https://github.com/Heey-Global/verity/issues/3393)) ([00a9397](https://github.com/Heey-Global/verity/commit/00a939703840be370464bcb5ad2a847a68e3a5c3))


### Bug Fixes

* **vault:** harden placeholder gateway header checks and host tracking ([#3397](https://github.com/Heey-Global/verity/issues/3397)) ([ef2e606](https://github.com/Heey-Global/verity/commit/ef2e6063e2eb1e9bde4f47e7fc68135a83fa905f))

## [4.127.0](https://github.com/Heey-Global/verity/compare/v4.126.0...v4.127.0) (2026-12-09)


### Features

* **mobile:** show how secrets reach a program and confirm plaintext explicitly ([#3391](https://github.com/Heey-Global/verity/issues/3391)) ([ef96164](https://github.com/Heey-Global/verity/commit/ef96164ddfcaa3842fcea9492dcb99709019ec7f))
* **sandbox:** egress connector proxies HTTPS for placeholder destinations ([#3382](https://github.com/Heey-Global/verity/issues/3382)) ([46f6747](https://github.com/Heey-Global/verity/commit/46f674774d215bee62453d17163a3754faeea675))
* **sandbox:** start managed dev servers holding placeholders behind the egress connector ([#3389](https://github.com/Heey-Global/verity/issues/3389)) ([9c82d13](https://github.com/Heey-Global/verity/commit/9c82d13a8a377c2b6a9aa5829669e5c81a2d2a7e))
* **sandbox:** start trusted CLI placeholder runs behind the egress connector ([#3387](https://github.com/Heey-Global/verity/issues/3387)) ([35d928d](https://github.com/Heey-Global/verity/commit/35d928d6be3056fc97543b8038f1c6afaaeecb91))
* **secrets:** deliver managed dev server secrets with destinations as placeholders ([#3390](https://github.com/Heey-Global/verity/issues/3390)) ([28ea146](https://github.com/Heey-Global/verity/commit/28ea1462a106acae3749eccf1121d992c51248c3))
* **secrets:** deliver trusted CLI secrets with destinations as placeholders ([#3388](https://github.com/Heey-Global/verity/issues/3388)) ([b04e620](https://github.com/Heey-Global/verity/commit/b04e620182e6f6391032df98041fc024197d407e))
* **vault:** hybrid post-quantum key establishment for backups and Safe imports ([#3378](https://github.com/Heey-Global/verity/issues/3378)) ([2ea494a](https://github.com/Heey-Global/verity/commit/2ea494ab7f4d60c7fc3cf7c2213462eb3bcbde08))
* **vault:** reach the placeholder gateway through the model egress leg ([#3377](https://github.com/Heey-Global/verity/issues/3377)) ([f01f935](https://github.com/Heey-Global/verity/commit/f01f935a368319de7267a8a5c5257927b94007a9))


### Bug Fixes

* **egress:** re-assess the host automatically after native package drift ([#3386](https://github.com/Heey-Global/verity/issues/3386)) ([5f8b870](https://github.com/Heey-Global/verity/commit/5f8b8700fe9ac33b4a5517bd0b6d87fa41911469))
* **egress:** report a stopped host controller and recover it on update ([#3384](https://github.com/Heey-Global/verity/issues/3384)) ([a97ea49](https://github.com/Heey-Global/verity/commit/a97ea49f3ffe8d1b32aa15c27ac5b584ef0f9bb2))
* **opencode:** read session Wiki files through Verity ([#3383](https://github.com/Heey-Global/verity/issues/3383)) ([c789c3a](https://github.com/Heey-Global/verity/commit/c789c3adeb836a75d327e470e7b5fc39b1853b86))
* **secrets:** name the refused argument instead of a bare validation_failed ([#3385](https://github.com/Heey-Global/verity/issues/3385)) ([4a3c3c6](https://github.com/Heey-Global/verity/commit/4a3c3c6d5c3d5a4fe694eb811256d4c46f1485fa))

## [4.126.0](https://github.com/Heey-Global/verity/compare/v4.125.0...v4.126.0) (2026-12-09)


### Features

* **secrets:** destinations for project secrets, enforced for brokered HTTP (ADR 0036) ([#3357](https://github.com/Heey-Global/verity/issues/3357)) ([5fec15c](https://github.com/Heey-Global/verity/commit/5fec15ce958b11ca483964d1fba1c274e1920c83))
* **server:** explain why the image sweep keeps unused images ([#3356](https://github.com/Heey-Global/verity/issues/3356)) ([2afa4ea](https://github.com/Heey-Global/verity/commit/2afa4eac96705d3061404e29b441e3cb61dc7b94))
* **server:** hand the egress CA to the placeholder gateway ([#3375](https://github.com/Heey-Global/verity/issues/3375)) ([4a5e0b5](https://github.com/Heey-Global/verity/commit/4a5e0b59cb0468c6e7ff68bd57a27f1413fe50c3))
* **vault:** placeholder gateway for destination-bound secrets (ADR 0036) ([#3364](https://github.com/Heey-Global/verity/issues/3364)) ([8629a40](https://github.com/Heey-Global/verity/commit/8629a40fb662d46a1ad833f90bd8e0e4cb0f9e4b))


### Bug Fixes

* **deps:** update agent clis ([#3361](https://github.com/Heey-Global/verity/issues/3361)) ([ba9a9c1](https://github.com/Heey-Global/verity/commit/ba9a9c1d5c87d50943bd177bd353934a615d8c6e))
* **deps:** update dependency @devcontainers/cli to v0.92.0 ([#3362](https://github.com/Heey-Global/verity/issues/3362)) ([22b2659](https://github.com/Heey-Global/verity/commit/22b26592b8f37617a5276d4ef399f45b8a6cdd6d))
* **deps:** update dependency corepack to v0.37.0 ([#3374](https://github.com/Heey-Global/verity/issues/3374)) ([356c1f1](https://github.com/Heey-Global/verity/commit/356c1f14644b0e48f0258abd280ebd6c40fbfe4b))
* **mcp:** drop OAuth tokens the MCP server rejects ([#3365](https://github.com/Heey-Global/verity/issues/3365)) ([46e64db](https://github.com/Heey-Global/verity/commit/46e64dbb835178aa3b2842ba2cbfacc029c069ee))
* **sandbox:** give the script sandbox's own root an account file ([#3368](https://github.com/Heey-Global/verity/issues/3368)) ([a44fde1](https://github.com/Heey-Global/verity/commit/a44fde1ab9e5a81d843601c544780aed3ea68855))
* **secrets:** accept Python isolation options in verity_secret_run ([#3367](https://github.com/Heey-Global/verity/issues/3367)) ([81426d7](https://github.com/Heey-Global/verity/commit/81426d71d79432725904fef0fd4c704bed29b4d7))
* **vault:** derive placeholder key identifiers from SHA-256 ([#3366](https://github.com/Heey-Global/verity/issues/3366)) ([760f05e](https://github.com/Heey-Global/verity/commit/760f05e6c1036ad7be37b8ecdb6a5f88b99076db))

## [4.125.0](https://github.com/Heey-Global/verity/compare/v4.124.0...v4.125.0) (2026-12-07)


### Features

* **backup:** restore the Safe master key from its escrow ([#3330](https://github.com/Heey-Global/verity/issues/3330)) ([e73fb3e](https://github.com/Heey-Global/verity/commit/e73fb3e8cca5dcd2d7ea04cf6458d3afd7e636ac))
* **mobile:** add the verity_docker approval card and a session allowance for reads ([#3347](https://github.com/Heey-Global/verity/issues/3347)) ([0d81370](https://github.com/Heey-Global/verity/commit/0d81370e95449a7186e8c249636c3cf324d978be))
* **mobile:** manage secrets stored in Verity with on-device encryption ([#3326](https://github.com/Heey-Global/verity/issues/3326)) ([dfe82b5](https://github.com/Heey-Global/verity/commit/dfe82b53f738583095f7215d745f5cddc7aeb5cf))
* **secret-contracts:** add destinations and placeholders for project secrets (ADR 0036) ([#3354](https://github.com/Heey-Global/verity/issues/3354)) ([9b42a37](https://github.com/Heey-Global/verity/commit/9b42a37aaac95d5b76fc6ed34271a600b01a0178))
* **secrets:** use a secret stored in Verity in further projects ([#3314](https://github.com/Heey-Global/verity/issues/3314)) ([745f653](https://github.com/Heey-Global/verity/commit/745f653a9967d14d146c0347d1bdd528b9efee92))
* **security:** sign preview connector images and expose update digests ([#3334](https://github.com/Heey-Global/verity/issues/3334)) ([514a4f6](https://github.com/Heey-Global/verity/commit/514a4f68158a41c3731abec25396d64c7ba7bb19))
* **security:** verify sandbox and preview connector images before use ([#3340](https://github.com/Heey-Global/verity/issues/3340)) ([4f5c10c](https://github.com/Heey-Global/verity/commit/4f5c10c1e3a2d01d6d53fb65b818f89abae29678))
* **security:** withdraw the Docker socket from the control-plane Runner ([#3348](https://github.com/Heey-Global/verity/issues/3348)) ([1db1084](https://github.com/Heey-Global/verity/commit/1db10843c34d18a8f907e284af9f716a6d51911b))
* **server:** add an approval-gated verity_docker tool for Control diagnostics ([#3333](https://github.com/Heey-Global/verity/issues/3333)) ([a14bcee](https://github.com/Heey-Global/verity/commit/a14bcee1b31e181b9dce973d47d0da395d58476d))
* **server:** add restart, stop, start and exec to verity_docker ([#3337](https://github.com/Heey-Global/verity/issues/3337)) ([054adf7](https://github.com/Heey-Global/verity/commit/054adf7854364dd43760aafcae9ee47cf8c0fa11))
* **vault:** escrow the Safe master key for the backup recovery key ([#3329](https://github.com/Heey-Global/verity/issues/3329)) ([e017d1a](https://github.com/Heey-Global/verity/commit/e017d1abd11d51d28ebcbad2c9de7ec348708f3b))
* **vault:** record plaintext releases of built-in secrets on the Safe volume ([#3352](https://github.com/Heey-Global/verity/issues/3352)) ([847d379](https://github.com/Heey-Global/verity/commit/847d379631ccd8c39d20cbb99248baa1df6b8191))


### Bug Fixes

* **backup:** check the escrowed Safe key against the snapshot's data keys ([#3350](https://github.com/Heey-Global/verity/issues/3350)) ([6f94300](https://github.com/Heey-Global/verity/commit/6f94300ae07730f8d2af77432d862663646b2bd0))
* **deps:** update agent clis ([#3321](https://github.com/Heey-Global/verity/issues/3321)) ([4572b96](https://github.com/Heey-Global/verity/commit/4572b96948385de3b3c426e233ad80ff7e1cd79b))
* **deps:** update agent clis ([#3344](https://github.com/Heey-Global/verity/issues/3344)) ([1a0c3cb](https://github.com/Heey-Global/verity/commit/1a0c3cb35d666fe9f358d67937a00ed23e9701a9))
* **deps:** update dependency @agentclientprotocol/sdk to v2.12.1 ([#3343](https://github.com/Heey-Global/verity/issues/3343)) ([108f29f](https://github.com/Heey-Global/verity/commit/108f29f16ec099b57a953b1cca44855760e8f8f2))
* **deps:** update gvisor runtime to release-20261123.2 ([#3172](https://github.com/Heey-Global/verity/issues/3172)) ([814d99d](https://github.com/Heey-Global/verity/commit/814d99dfb169a6a9ca6e8806bbe720e5b29a3f0b))
* **deps:** update gvisor runtime to v20261130 ([#3322](https://github.com/Heey-Global/verity/issues/3322)) ([2451ba9](https://github.com/Heey-Global/verity/commit/2451ba9569b20068e9b3ba91e7afc3d2dcdc59d2))
* **installer:** repair a promoted server with a stopped bootstrap container ([#3335](https://github.com/Heey-Global/verity/issues/3335)) ([da0661d](https://github.com/Heey-Global/verity/commit/da0661d7b805f8c4a2651d52a9d07768e0174db1))
* **sandbox:** diagnose protected builds and reconcile host starts ([#3332](https://github.com/Heey-Global/verity/issues/3332)) ([4e9a483](https://github.com/Heey-Global/verity/commit/4e9a483d2e34deddf3fbc3b56dcf70b58e887ece))
* **server:** retry runner resource cleanup after project deletion ([#3349](https://github.com/Heey-Global/verity/issues/3349)) ([80b7577](https://github.com/Heey-Global/verity/commit/80b7577ae844b84fb5724d0dba8ab8382981dd17))
* **vault:** harden the Safe container and create its key only on a mounted volume ([#3351](https://github.com/Heey-Global/verity/issues/3351)) ([b4d7c2f](https://github.com/Heey-Global/verity/commit/b4d7c2f538d711d8eafe7b87eb9ff1ab95b9d838))

## [4.124.0](https://github.com/Heey-Global/verity/compare/v4.123.0...v4.124.0) (2026-12-05)


### Features

* **accounts:** share one OpenCode provider key with selected members ([#3298](https://github.com/Heey-Global/verity/issues/3298)) ([f5f4945](https://github.com/Heey-Global/verity/commit/f5f49450d45ce5c83514ce62c7f615e6c3e40e2a))
* **accounts:** show when an AI account's sign-in expired ([#3282](https://github.com/Heey-Global/verity/issues/3282)) ([7c74e77](https://github.com/Heey-Global/verity/commit/7c74e77229653d1043b03d350ea46d67803105ac))
* **secret-contracts:** describe built-in Safe storage ([#3296](https://github.com/Heey-Global/verity/issues/3296)) ([92635fc](https://github.com/Heey-Global/verity/commit/92635fc0b5aabf9440afd72b457635606141b5c4))
* **secrets:** enforce per-secret usage rules for secrets stored in Verity ([#3312](https://github.com/Heey-Global/verity/issues/3312)) ([a3c305f](https://github.com/Heey-Global/verity/commit/a3c305f31358454f65ab87a61506e79af1b6b4f9))
* **self-update:** back up before a PostgreSQL major upgrade and compare row content ([#3304](https://github.com/Heey-Global/verity/issues/3304)) ([c3bad8b](https://github.com/Heey-Global/verity/commit/c3bad8b9a08d371de8d8d85d9cd408f673724fcf))
* **self-update:** show the database and guide PostgreSQL major upgrades in the app ([#3297](https://github.com/Heey-Global/verity/issues/3297)) ([c83b383](https://github.com/Heey-Global/verity/commit/c83b383413cf3f4874cf94df090403a80bb8fafe))
* **server:** let agents use secrets stored in Verity ([#3306](https://github.com/Heey-Global/verity/issues/3306)) ([0b1bfd0](https://github.com/Heey-Global/verity/commit/0b1bfd07aa75d2c868075098b247428a90606890))
* **server:** store and manage secrets in the Secret Safe per project ([#3303](https://github.com/Heey-Global/verity/issues/3303)) ([6fa61b6](https://github.com/Heey-Global/verity/commit/6fa61b68fa7415a0d5b495ff8f3d679f6eb52354))
* **vault:** store built-in secrets in the Secret Safe ([#3299](https://github.com/Heey-Global/verity/issues/3299)) ([74eb99b](https://github.com/Heey-Global/verity/commit/74eb99b8b5e54ddb2a6604f598ba7014d3f1c789))


### Bug Fixes

* **accounts:** attribute shared OpenCode usage to its runner turn ([#3305](https://github.com/Heey-Global/verity/issues/3305)) ([ce83272](https://github.com/Heey-Global/verity/commit/ce832725cc8ccc28bbcf78481a7396ad0dd709ea))
* **accounts:** bind shared OpenCode permission edits to their access ([#3307](https://github.com/Heey-Global/verity/issues/3307)) ([7a42e35](https://github.com/Heey-Global/verity/commit/7a42e354267beb6f338f0975a5ef1e9b520ff6ee))
* **accounts:** keep shared OpenCode credentials consistent ([#3302](https://github.com/Heey-Global/verity/issues/3302)) ([899d3ed](https://github.com/Heey-Global/verity/commit/899d3ed6a3ce88c663be6ee2eda0af91f3ff6abf))
* **deps:** lift the minimatch override to the patched 11.0.10 ([#3311](https://github.com/Heey-Global/verity/issues/3311)) ([e2220df](https://github.com/Heey-Global/verity/commit/e2220df83110b33ec80baab0ea1e09643d5aa1e2))
* **deps:** update agent clis ([#3293](https://github.com/Heey-Global/verity/issues/3293)) ([5ed83e5](https://github.com/Heey-Global/verity/commit/5ed83e549184596d66bd11ff1b9e455bf5f20f81))
* **deps:** update dependency @fastify/websocket to v11.3.8 ([#3291](https://github.com/Heey-Global/verity/issues/3291)) ([556a5c8](https://github.com/Heey-Global/verity/commit/556a5c863b717b9d23f20f8dd7db51f2687dd22e))
* **storage:** preserve dependency backups when timestamps match ([#3300](https://github.com/Heey-Global/verity/issues/3300)) ([3784bba](https://github.com/Heey-Global/verity/commit/3784bba3f1d05d3fb1405fcd9cacd6feb4222ad4))
* **storage:** reclaim unchanged dependency recovery copies ([#3288](https://github.com/Heey-Global/verity/issues/3288)) ([7ac1e55](https://github.com/Heey-Global/verity/commit/7ac1e55ed46906b6fd1d1b881cfb4f6388f9d0f7))

## [4.123.0](https://github.com/Heey-Global/verity/compare/v4.122.0...v4.123.0) (2026-12-04)


### Features

* **vault:** deliver brokered HTTP requests from the Secret Safe service ([#3264](https://github.com/Heey-Global/verity/issues/3264)) ([e172884](https://github.com/Heey-Global/verity/commit/e1728842cd99c06ebb626b2d87e701e95c4aa81c))
* **vault:** release CLI and dev-server secrets through the Secret Safe service ([#3272](https://github.com/Heey-Global/verity/issues/3272)) ([4ddd45c](https://github.com/Heey-Global/verity/commit/4ddd45c5654daa3cd66d64996b074583fba586bb))


### Bug Fixes

* **accounts:** keep a person's chosen AI account across switches ([#3268](https://github.com/Heey-Global/verity/issues/3268)) ([05a861d](https://github.com/Heey-Global/verity/commit/05a861dd5593dcc4ee5e75427e96b3042dde390d))
* **ci:** retry recovery registry pushes that time out ([#3281](https://github.com/Heey-Global/verity/issues/3281)) ([1a3ef12](https://github.com/Heey-Global/verity/commit/1a3ef1252adf3ddbf7a9d8e06bafe70f6261cf38))
* **images:** keep the mobile app's dependencies out of the Server image ([#3266](https://github.com/Heey-Global/verity/issues/3266)) ([80c977b](https://github.com/Heey-Global/verity/commit/80c977b6443629efb4087fa32c71e69f84d7d3f3))
* **network:** allow OSV as a system destination ([#3275](https://github.com/Heey-Global/verity/issues/3275)) ([38a4adf](https://github.com/Heey-Global/verity/commit/38a4adf2331dede0e7d51daae9dc53d621d452d7))
* **vault:** bound and cancel the Safe's Doppler downloads ([#3278](https://github.com/Heey-Global/verity/issues/3278)) ([fad15f5](https://github.com/Heey-Global/verity/commit/fad15f5c37643cccda27048e5a31258b12d2c07b))


### Performance Improvements

* **ci:** balance recovery smoke scenarios ([#3279](https://github.com/Heey-Global/verity/issues/3279)) ([93aac25](https://github.com/Heey-Global/verity/commit/93aac25ea5008bc2c6f19a15ee27e68d16ecdd22))
* **server:** keep a repository's default branch an hour for pull request resolution ([#3274](https://github.com/Heey-Global/verity/issues/3274)) ([8c1d30c](https://github.com/Heey-Global/verity/commit/8c1d30ca264e8be51e6fa911efeb76ab49d743cf))
* **server:** read a repository's default branch once an hour in discovery ([#3265](https://github.com/Heey-Global/verity/issues/3265)) ([db1c7d8](https://github.com/Heey-Global/verity/commit/db1c7d8b03d2b3236ae5ad9721d761480b626b10))
* **server:** read legacy commit statuses once every check run has finished ([#3280](https://github.com/Heey-Global/verity/issues/3280)) ([e40d9d3](https://github.com/Heey-Global/verity/commit/e40d9d342c3e42419838de1c65c974b3ff238994))
* **server:** read settled merged pull requests every half hour in the repository sweep ([#3277](https://github.com/Heey-Global/verity/issues/3277)) ([8bd26f4](https://github.com/Heey-Global/verity/commit/8bd26f4b1efe8187a5d3ce85a9e5b21277ed6acd))

## [4.122.0](https://github.com/Heey-Global/verity/compare/v4.121.0...v4.122.0) (2026-12-04)


### Features

* **accounts:** manage several and managed AI accounts in the app ([#3263](https://github.com/Heey-Global/verity/issues/3263)) ([64e3fe4](https://github.com/Heey-Global/verity/commit/64e3fe46ae25c73900a21542c73d215b2d8ce7e2))
* **accounts:** managed AI accounts assigned by an administrator, and given with invitations ([#3253](https://github.com/Heey-Global/verity/issues/3253)) ([aad6b00](https://github.com/Heey-Global/verity/commit/aad6b00347cfd59694a829ac4ba5fca79e98ffb7))
* **self-update:** guided PostgreSQL major upgrade in the Updater ([#3254](https://github.com/Heey-Global/verity/issues/3254)) ([e5a668d](https://github.com/Heey-Global/verity/commit/e5a668db711c8181aff58d9b40c9c4adfc93c4d0))


### Bug Fixes

* **ci:** park the recovery installation before ownership maintenance ([#3256](https://github.com/Heey-Global/verity/issues/3256)) ([bff2251](https://github.com/Heey-Global/verity/commit/bff225112aa43491c3865da2da4e7a7c51aa1825))
* **images:** keep the npm cache out of agent CLI install layers ([#3262](https://github.com/Heey-Global/verity/issues/3262)) ([c0619f5](https://github.com/Heey-Global/verity/commit/c0619f5e9ec7142ce625e65a311b013f680186d4))
* **sandbox:** repair protected devcontainer builds ([#3250](https://github.com/Heey-Global/verity/issues/3250)) ([9f2bf8c](https://github.com/Heey-Global/verity/commit/9f2bf8ca1f78ac99f9b4f40926bfa04f9e9363b6))


### Performance Improvements

* **server:** settle merged pull requests whose merge-commit CI finished red ([#3261](https://github.com/Heey-Global/verity/issues/3261)) ([c5e5d6b](https://github.com/Heey-Global/verity/commit/c5e5d6b3f64cc5dda144d6961d8230332b9273e5))

## [4.121.0](https://github.com/Heey-Global/verity/compare/v4.120.0...v4.121.0) (2026-12-04)


### Features

* **accounts:** several AI accounts per person, chosen per session ([#3248](https://github.com/Heey-Global/verity/issues/3248)) ([ecc76ce](https://github.com/Heey-Global/verity/commit/ecc76ceff1f149d461ea005c2dc6ce1cb04bda9c))
* **qa:** start a fix session from "Where time is lost" ([#3231](https://github.com/Heey-Global/verity/issues/3231)) ([d3aa8a1](https://github.com/Heey-Global/verity/commit/d3aa8a199aace494cc96964a11e51cd0e7de7f16))
* **server:** route secret use through one access module and audit each use ([#3246](https://github.com/Heey-Global/verity/issues/3246)) ([248f741](https://github.com/Heey-Global/verity/commit/248f741caafb4b0f51eae4f19d883412c32c9313))
* **sessions:** let a session's issue link end, change or be removed ([#3241](https://github.com/Heey-Global/verity/issues/3241)) ([cc083cc](https://github.com/Heey-Global/verity/commit/cc083cc88a4801242a8b84037c5d20119e9021b9))


### Bug Fixes

* **auth:** show the Claude sign-in link again and reap stalled login processes ([#3247](https://github.com/Heey-Global/verity/issues/3247)) ([0de1730](https://github.com/Heey-Global/verity/commit/0de1730e85caed0c649296148baad4c72e19ea39))
* **deps:** update dependency @anthropic-ai/claude-code to v2.1.333 ([#3233](https://github.com/Heey-Global/verity/issues/3233)) ([4cedd39](https://github.com/Heey-Global/verity/commit/4cedd397748d5df6c240a290610b291fcd43bbe7))
* **deps:** update dependency minimatch to v11.0.10 ([#3234](https://github.com/Heey-Global/verity/issues/3234)) ([197e47b](https://github.com/Heey-Global/verity/commit/197e47b8d95578975619eb8921849811a311f62a))
* **qa:** let the server's answer replace a just-started fix, and drop dropped tasks ([#3237](https://github.com/Heey-Global/verity/issues/3237)) ([c7cd07a](https://github.com/Heey-Global/verity/commit/c7cd07a858e65cb359f848e1a8688dd5376d1db6))
* **sandbox:** update the project checkout from the remote before a manual rebuild ([#3242](https://github.com/Heey-Global/verity/issues/3242)) ([0b912df](https://github.com/Heey-Global/verity/commit/0b912df8a4adf703c07b375416a3317b852b88bb))
* **self-update:** keep every supported PostgreSQL major maintained ([#3245](https://github.com/Heey-Global/verity/issues/3245)) ([21e4b78](https://github.com/Heey-Global/verity/commit/21e4b78172e345cbfe992e2fbbff77a8f4ccff9e))

## [4.120.0](https://github.com/Heey-Global/verity/compare/v4.119.0...v4.120.0) (2026-12-03)


### Features

* keep favorites and overview order per person ([#3220](https://github.com/Heey-Global/verity/issues/3220)) ([204e3ab](https://github.com/Heey-Global/verity/commit/204e3ab84b53f802f9e857e62b3106d5762b7cde))
* **network-shares:** stream workspace transfers and verified recursive deletion ([#3224](https://github.com/Heey-Global/verity/issues/3224)) ([b079ba7](https://github.com/Heey-Global/verity/commit/b079ba79244c453cc84c708d4cd14bb735e0a030))
* offer project screens by the viewer's project rights ([#3228](https://github.com/Heey-Global/verity/issues/3228)) ([b938a58](https://github.com/Heey-Global/verity/commit/b938a5861da8276c6e2a7b89814f676d41370f4a))


### Bug Fixes

* **mcp-apps:** run app actions without approval and keep the card result ([#3223](https://github.com/Heey-Global/verity/issues/3223)) ([041232a](https://github.com/Heey-Global/verity/commit/041232a316692cea39cb6623fc79584588fdc01e))

## [4.119.0](https://github.com/Heey-Global/verity/compare/v4.118.0...v4.119.0) (2026-12-03)


### Features

* **assistant:** send photos and files from Verity's panel ([#3217](https://github.com/Heey-Global/verity/issues/3217)) ([c2f2637](https://github.com/Heey-Global/verity/commit/c2f2637988f0c5e04fd50cfbede4b7008d4f9a6c))
* carry the viewer's rights on project rows and session detail ([#3204](https://github.com/Heey-Global/verity/issues/3204)) ([9336f9b](https://github.com/Heey-Global/verity/commit/9336f9bb572931ccec0bf8ba0d3340d108c9ea4b))
* **mobile:** offer Home and project page actions by the viewer's project rights ([#3219](https://github.com/Heey-Global/verity/issues/3219)) ([a404e8a](https://github.com/Heey-Global/verity/commit/a404e8abf697ed4e6e92e8c1a6d7fec95e2cedd5))
* **mobile:** offer session actions by the viewer's project rights ([#3210](https://github.com/Heey-Global/verity/issues/3210)) ([8e9373d](https://github.com/Heey-Global/verity/commit/8e9373d6c06340b220d006078d46a7574d609b9e))
* open push, previews, meeting upload, QA cards and search to members ([#3200](https://github.com/Heey-Global/verity/issues/3200)) ([d682b0f](https://github.com/Heey-Global/verity/commit/d682b0f6fb17517a1e1ac765841fc4288f5d8501))
* **qa:** name where CI time is lost, with a task for each ([#3187](https://github.com/Heey-Global/verity/issues/3187)) ([d0ba572](https://github.com/Heey-Global/verity/commit/d0ba5727604c86434b5f902ce92bcddf64833f43))
* **qa:** rebuild the case page and add Repair now ([#3214](https://github.com/Heey-Global/verity/issues/3214)) ([b355aec](https://github.com/Heey-Global/verity/commit/b355aec166819a3cc6c856c4aaae35551c4c4eb1))
* **qa:** show each case's real stage and why nobody repairs it ([#3208](https://github.com/Heey-Global/verity/issues/3208)) ([d01ea1a](https://github.com/Heey-Global/verity/commit/d01ea1a7be235b7716de147cd9260d7d12cf33a9))


### Bug Fixes

* **deps:** Bump cross-spawn ([#3176](https://github.com/Heey-Global/verity/issues/3176)) ([779918a](https://github.com/Heey-Global/verity/commit/779918ae822e7f93867e2871e738e81b15e00b78))
* **deps:** update dependency @opencode/cli to v2.4.3 ([#3202](https://github.com/Heey-Global/verity/issues/3202)) ([f2bdebc](https://github.com/Heey-Global/verity/commit/f2bdebcc70e435f9f489d1a662d977ffb5f608f6))
* **mobile:** remember dismissed running server hints ([#3206](https://github.com/Heey-Global/verity/issues/3206)) ([e1a1cbc](https://github.com/Heey-Global/verity/commit/e1a1cbc6c21a3bd9b5488737529d7acb57c3a227))
* show invited members only the connectors that run for them ([#3197](https://github.com/Heey-Global/verity/issues/3197)) ([6c00eb6](https://github.com/Heey-Global/verity/commit/6c00eb605e576b4589bbbc7c69a7dbffcca0bc5f))

## [4.118.0](https://github.com/Heey-Global/verity/compare/v4.117.0...v4.118.0) (2026-12-02)


### Features

* **drive:** transfer binary files through session workspaces ([#3178](https://github.com/Heey-Global/verity/issues/3178)) ([e319df9](https://github.com/Heey-Global/verity/commit/e319df979cd61cc8245e0178e1826483638f2af0))
* **qa:** collect weekly CI metrics for GitHub and Forgejo projects ([#3177](https://github.com/Heey-Global/verity/issues/3177)) ([3100310](https://github.com/Heey-Global/verity/commit/3100310a6af3f51c294dc642e11237eb90edb7bb))
* **qa:** leave a numbers-only process report when a session ends ([#3179](https://github.com/Heey-Global/verity/issues/3179)) ([3777451](https://github.com/Heey-Global/verity/commit/37774519be60fc1fb3989b7fd1e9653e023b1aba))
* **qa:** list cases in progress and their history instead of QA's steps ([#3175](https://github.com/Heey-Global/verity/issues/3175)) ([47e4bde](https://github.com/Heey-Global/verity/commit/47e4bde8d8e203543ccf09f3652bd56ade69b572))
* **qa:** repair each case in one session named after it ([#3173](https://github.com/Heey-Global/verity/issues/3173)) ([11c42cb](https://github.com/Heey-Global/verity/commit/11c42cb9accc112fd5e897b9a2dbafd69d8732dc))


### Bug Fixes

* **ci:** project OTA release PR listings to fit the child output buffer ([#3161](https://github.com/Heey-Global/verity/issues/3161)) ([b736db9](https://github.com/Heey-Global/verity/commit/b736db9878ca9bc7a3764d1ab7762c4c43cca13a))
* **deps:** raise the minimatch override past the patched 11.0.8 ([#3164](https://github.com/Heey-Global/verity/issues/3164)) ([a515f97](https://github.com/Heey-Global/verity/commit/a515f970e5aac625772b283249192b6ad6005056))
* **deps:** update dependency @fastify/compress to v9.3.1 ([#3170](https://github.com/Heey-Global/verity/issues/3170)) ([230b323](https://github.com/Heey-Global/verity/commit/230b3232c16a51e3c664fb29c135f4cb4dee6859))
* **deps:** update dependency sharp to v0.35.6 ([#3171](https://github.com/Heey-Global/verity/issues/3171)) ([213f808](https://github.com/Heey-Global/verity/commit/213f8080b26e7f6b7638c6999500ea030a0364b8))
* **qa:** stop a green check from reopening a resolved failure ([#3163](https://github.com/Heey-Global/verity/issues/3163)) ([a3715b3](https://github.com/Heey-Global/verity/commit/a3715b367c3619ecb592021414149185b474f4b7))
* **release:** read pull request listings past the default output buffer ([#3162](https://github.com/Heey-Global/verity/issues/3162)) ([c72142c](https://github.com/Heey-Global/verity/commit/c72142cf8d1f7a5f460e03c3269a6fb7bef15941))


### Performance Improvements

* **server:** read green merged pull requests every half hour in the sweep ([#3174](https://github.com/Heey-Global/verity/issues/3174)) ([e52d99f](https://github.com/Heey-Global/verity/commit/e52d99f5341a23c88a026b9e79321f5909e2ad90))

## [4.117.0](https://github.com/Heey-Global/verity/compare/v4.116.0...v4.117.0) (2026-12-01)


### Features

* **metrics:** report GitHub calls per cause and endpoint kind ([#3154](https://github.com/Heey-Global/verity/issues/3154)) ([1e8fba7](https://github.com/Heey-Global/verity/commit/1e8fba729487ab6a9765d50b8f3fc9902ac44afd))


### Bug Fixes

* **deps:** update glob override to 14.0.6 ([#3149](https://github.com/Heey-Global/verity/issues/3149)) ([2ea1dad](https://github.com/Heey-Global/verity/commit/2ea1dad3775f0a4ecf7be65523880deb8a87d793))
* **network-shares:** preserve SMB private-use filenames ([#3156](https://github.com/Heey-Global/verity/issues/3156)) ([7f665c8](https://github.com/Heey-Global/verity/commit/7f665c8ee8d6bf1599b0f104186b75e7706842a1))
* **server:** give legacy sessions to Verity Control and its topic to administrators ([#3150](https://github.com/Heey-Global/verity/issues/3150)) ([36d0238](https://github.com/Heey-Global/verity/commit/36d02388f1242d3347a22e73a1a9c03104c0ba8d))

## [4.116.0](https://github.com/Heey-Global/verity/compare/v4.115.1...v4.116.0) (2026-12-01)


### Features

* **network-shares:** download files to session workspaces ([#3147](https://github.com/Heey-Global/verity/issues/3147)) ([7b54f88](https://github.com/Heey-Global/verity/commit/7b54f888e35494f13d50604094a34e8824e5263e))
* **server:** require a project for every session except Verity Control ([#3146](https://github.com/Heey-Global/verity/issues/3146)) ([64efb3d](https://github.com/Heey-Global/verity/commit/64efb3d84af5dfab38cc8d4d5edf9dfa349f0cde))


### Bug Fixes

* **deps:** Bump cross-spawn from 7.0.6 to 7.1.2 ([#3131](https://github.com/Heey-Global/verity/issues/3131)) ([be330ce](https://github.com/Heey-Global/verity/commit/be330ce7938e86a9af94ebfa8f6dbe9810eec506))
* **deps:** update dependency ws to v8.23.1 ([#3125](https://github.com/Heey-Global/verity/issues/3125)) ([fbba056](https://github.com/Heey-Global/verity/commit/fbba0565d212f492d00132c7bfd74e206498819d))
* **server:** roll a seccomp profile change through working Sandboxes gradually ([#3132](https://github.com/Heey-Global/verity/issues/3132)) ([003a2ba](https://github.com/Heey-Global/verity/commit/003a2ba24aa2e2883ff8b8f4c70ba734e66f8407))
* **web:** show the app version and server release notes ([#3123](https://github.com/Heey-Global/verity/issues/3123)) ([85bcdeb](https://github.com/Heey-Global/verity/commit/85bcdebc8fa68da629d8310190f661bc423f73ef))


### Performance Improvements

* **github:** name the session overview and storage status readers ([#3141](https://github.com/Heey-Global/verity/issues/3141)) ([dbf31a5](https://github.com/Heey-Global/verity/commit/dbf31a50bdec7ed38934b77afe2ab27769296017))
* **github:** revalidate discovery reads and count not-modified calls ([#3139](https://github.com/Heey-Global/verity/issues/3139)) ([3e44dc6](https://github.com/Heey-Global/verity/commit/3e44dc6fdebb337ceb052be81da508c6ba21c70a))
* **live:** revalidate observed resources with the last answer's tag ([#3144](https://github.com/Heey-Global/verity/issues/3144)) ([a826698](https://github.com/Heey-Global/verity/commit/a826698b8dd33577aaee03ed14b7cdabcdad7dc3))
* **mobile:** follow sessions without a project on their own topic ([#3148](https://github.com/Heey-Global/verity/issues/3148)) ([5ae636b](https://github.com/Heey-Global/verity/commit/5ae636b5f20e38c2de7dfcdd291c7e71a169b87f))

## [4.115.1](https://github.com/Heey-Global/verity/compare/v4.115.0...v4.115.1) (2026-12-01)


### Bug Fixes

* **server:** give gVisor project Sandboxes a seccomp profile that admits script isolation ([#3128](https://github.com/Heey-Global/verity/issues/3128)) ([f17b59a](https://github.com/Heey-Global/verity/commit/f17b59a64d0d16f9cf59ff5baebc55f18670cd57))

## [4.115.0](https://github.com/Heey-Global/verity/compare/v4.114.0...v4.115.0) (2026-11-30)


### Features

* **network-shares:** browse and change network share folders in the session file explorer ([#3118](https://github.com/Heey-Global/verity/issues/3118)) ([af27d69](https://github.com/Heey-Global/verity/commit/af27d694cc13fab81476059c8876dfb9b03c9fb1))


### Bug Fixes

* **deps:** update agent clis ([#3102](https://github.com/Heey-Global/verity/issues/3102)) ([782f628](https://github.com/Heey-Global/verity/commit/782f62818261e28406fd4f7bc4705c20b34d6ea4))
* **deps:** update gvisor runtime to release-20261123.1 ([#3103](https://github.com/Heey-Global/verity/issues/3103)) ([6c96453](https://github.com/Heey-Global/verity/commit/6c964539ee54bd164d54a4aecac951b6cd5eda5c))
* **project-relay:** contain peer resets on raw streams ([#3114](https://github.com/Heey-Global/verity/issues/3114)) ([6c72523](https://github.com/Heey-Global/verity/commit/6c72523cf17167b21be8a17227a41ec72d5307a6))
* **release:** retry failed pull request page decoding ([#3116](https://github.com/Heey-Global/verity/issues/3116)) ([e90b624](https://github.com/Heey-Global/verity/commit/e90b6247d6abc66d84355113f29198fc512c0f4b))
* **server:** name the stalled step when a devcontainer build times out ([#3109](https://github.com/Heey-Global/verity/issues/3109)) ([6b1033b](https://github.com/Heey-Global/verity/commit/6b1033bc8009c825fbd8b3a810e6987cc5b54301))
* **server:** restore gateway routes after relay restart ([#3119](https://github.com/Heey-Global/verity/issues/3119)) ([8c7e31e](https://github.com/Heey-Global/verity/commit/8c7e31ec05e1e347edab12cbc01035eff8bc46ba))
* **server:** wake a slept project whose relay generation was re-registered ([#3111](https://github.com/Heey-Global/verity/issues/3111)) ([55de13d](https://github.com/Heey-Global/verity/commit/55de13d476d71ef524efddafe7ee8c93dbf7614a))
* **website:** switch analytics to Umami ([#3105](https://github.com/Heey-Global/verity/issues/3105)) ([2b489a6](https://github.com/Heey-Global/verity/commit/2b489a60d80911842fea9cc48e1f36d95a5e88bc))


### Performance Improvements

* **matrix:** hold the connector's bindings read until there is work ([#3120](https://github.com/Heey-Global/verity/issues/3120)) ([eee80e6](https://github.com/Heey-Global/verity/commit/eee80e6ac3da284028a191e62eb4dcc7afd8ccfb))
* **server:** announce task writes from the store and observe a digest; trim Matrix bindings ([#3110](https://github.com/Heey-Global/verity/issues/3110)) ([4b4fcde](https://github.com/Heey-Global/verity/commit/4b4fcdefb30a11876f17fe20398e3ae11f12831a))

## [4.114.0](https://github.com/Heey-Global/verity/compare/v4.113.0...v4.114.0) (2026-11-29)


### Features

* **qa:** show what QA does in plain words, open its chat anytime, and keep QA beside the project on wide screens ([#3084](https://github.com/Heey-Global/verity/issues/3084)) ([59badf8](https://github.com/Heey-Global/verity/commit/59badf897afafa3b9ef971ec16c1b98c380ba487))


### Bug Fixes

* **server:** stop flagging Python caches in the Documents sync notice ([#3086](https://github.com/Heey-Global/verity/issues/3086)) ([f97b77f](https://github.com/Heey-Global/verity/commit/f97b77fc3899e6267c1edd2b111a3f848dec9904))
* **storage:** let automatic reclamation free regenerable data under low disk ([#3095](https://github.com/Heey-Global/verity/issues/3095)) ([09b2165](https://github.com/Heey-Global/verity/commit/09b2165bec93eeac4f8d3f7ceff4c02e63827f28))


### Performance Improvements

* make session deletion fast and report admitted deletions as accepted ([#3099](https://github.com/Heey-Global/verity/issues/3099)) ([ebde5da](https://github.com/Heey-Global/verity/commit/ebde5da3842c644cc79a4f338219d2a1b83a8a42))

## [4.113.0](https://github.com/Heey-Global/verity/compare/v4.112.0...v4.113.0) (2026-11-29)


### Features

* **mobile:** show the project name in the session header ([#3075](https://github.com/Heey-Global/verity/issues/3075)) ([7159797](https://github.com/Heey-Global/verity/commit/7159797c23d35087ee48abb7d143f4f245b10e85))
* **mockups:** show HTML mockups whole and swipeable like pictures ([#3083](https://github.com/Heey-Global/verity/issues/3083)) ([55923ff](https://github.com/Heey-Global/verity/commit/55923ffd66ef8500e69d8ee7a26619332a14469a))
* **network-shares:** set network folder access per team member ([#3089](https://github.com/Heey-Global/verity/issues/3089)) ([8fd36cc](https://github.com/Heey-Global/verity/commit/8fd36cc24b83abab376cb1f21e0bc76900d0cbb7))


### Bug Fixes

* **dependencies:** support nested npm packages ([#3079](https://github.com/Heey-Global/verity/issues/3079)) ([3dd73d0](https://github.com/Heey-Global/verity/commit/3dd73d0ef81db2fa56e82c4869ee06ab0c4682d5))
* **deps:** update dependency @agentclientprotocol/sdk to v2.12.0 ([#3044](https://github.com/Heey-Global/verity/issues/3044)) ([840a48e](https://github.com/Heey-Global/verity/commit/840a48e19444f061609708f5c3587bbd2dcc648f))
* **deps:** update dependency @napi-rs/canvas to v1.2.1 ([#3065](https://github.com/Heey-Global/verity/issues/3065)) ([262ef8d](https://github.com/Heey-Global/verity/commit/262ef8d047495ca26f60c8ec44c49cd12e1fa6f0))
* **deps:** update dependency @opencode/cli to v2.4.2 ([#3068](https://github.com/Heey-Global/verity/issues/3068)) ([a2deea5](https://github.com/Heey-Global/verity/commit/a2deea563cdf7b062894433320be2d2548a1a69e))
* **deps:** update matrix-rust-sdk to v0.20.0 ([#3066](https://github.com/Heey-Global/verity/issues/3066)) ([41d04ec](https://github.com/Heey-Global/verity/commit/41d04ec3e42bafe1846726d1e952be70bd41e674))
* **sandbox:** clarify dependency preparation failures before push ([#3074](https://github.com/Heey-Global/verity/issues/3074)) ([50902bc](https://github.com/Heey-Global/verity/commit/50902bcf4135f5583c7043b27af24e9b713d5e6c))
* **server:** stream held MCP gateway calls so approvals outlive the client's 60 s header deadline ([#3057](https://github.com/Heey-Global/verity/issues/3057)) ([f9ea50e](https://github.com/Heey-Global/verity/commit/f9ea50e8078fb00b2645cf105f55769c0eef9a76))
* **session:** filter completed PRs and align dismiss button ([#3082](https://github.com/Heey-Global/verity/issues/3082)) ([866798c](https://github.com/Heey-Global/verity/commit/866798c99f5ef90a5464213966b3039e36cad3e8))
* **session:** split large broker stdin writes ([#3072](https://github.com/Heey-Global/verity/issues/3072)) ([3f6b563](https://github.com/Heey-Global/verity/commit/3f6b563883e40b0fe0b7029b874e17b32e8efd6d))


### Performance Improvements

* **server:** read monitored pull requests again only when their head moves, and name GitHub readers ([#3071](https://github.com/Heey-Global/verity/issues/3071)) ([1c17a22](https://github.com/Heey-Global/verity/commit/1c17a22386580edd557bccd54911409cd5cdd891))
* **server:** revalidate Matrix bindings and announce public share changes ([#3076](https://github.com/Heey-Global/verity/issues/3076)) ([b95e8dc](https://github.com/Heey-Global/verity/commit/b95e8dcd4949d132f3349945ef716f8ede3cfdd1))
* **tasks:** compress and revalidate task list reads ([#3088](https://github.com/Heey-Global/verity/issues/3088)) ([49a944c](https://github.com/Heey-Global/verity/commit/49a944c6e062eb6bac01d3a949b19e0effb64e65))

## [4.112.0](https://github.com/Heey-Global/verity/compare/v4.111.0...v4.112.0) (2026-11-28)


### Features

* **network-shares:** let agents create folders and rename, move and delete items ([#3032](https://github.com/Heey-Global/verity/issues/3032)) ([955aaaf](https://github.com/Heey-Global/verity/commit/955aaafae88e1e8d9872c8d30bcd2a4c9adccbfe))


### Bug Fixes

* **deps:** update agent clis ([#3043](https://github.com/Heey-Global/verity/issues/3043)) ([0afd851](https://github.com/Heey-Global/verity/commit/0afd8519510436806fb80c72635d3c45436dbe12))
* **deps:** update gvisor runtime to v20261123 ([#3045](https://github.com/Heey-Global/verity/issues/3045)) ([8f833d9](https://github.com/Heey-Global/verity/commit/8f833d9bfd2e08534c4b881cdcbc9811feeeae63))
* **live:** keep the last pull request status while a refresh is out ([#3049](https://github.com/Heey-Global/verity/issues/3049)) ([1ee8695](https://github.com/Heey-Global/verity/commit/1ee8695d0f5501ce89d320e835f2ed5ff67821d3))
* **mobile:** send MCP app tool calls as JSON so the server stops refusing them with 415 ([#3053](https://github.com/Heey-Global/verity/issues/3053)) ([2f96bf8](https://github.com/Heey-Global/verity/commit/2f96bf8636a7f0fa66f38e4ea10da2783eb49d02))
* **server:** compress opted-in responses and read unwatched pull requests at a background cadence ([#3046](https://github.com/Heey-Global/verity/issues/3046)) ([e764900](https://github.com/Heey-Global/verity/commit/e764900774e287f2b00b1a7d24b942f1763bff8e))


### Performance Improvements

* **server:** list open pull requests once per repository for the sweep ([#3050](https://github.com/Heey-Global/verity/issues/3050)) ([6f10cbd](https://github.com/Heey-Global/verity/commit/6f10cbd12ed0c8d234728704d814a40b258554bc))
* **server:** read pull requests of sessions quiet for days every half hour ([#3051](https://github.com/Heey-Global/verity/issues/3051)) ([50511df](https://github.com/Heey-Global/verity/commit/50511dface1ce52b9f20fee319cead6758ec9808))

## [4.111.0](https://github.com/Heey-Global/verity/compare/v4.110.0...v4.111.0) (2026-11-27)


### Features

* **live:** announce branch changes of open sessions in their session row ([#3022](https://github.com/Heey-Global/verity/issues/3022)) ([b265c2a](https://github.com/Heey-Global/verity/commit/b265c2a8baef386a85367ffeed46445c61200e40))
* **live:** announce changes that reach the overview only as invalidations ([#3028](https://github.com/Heey-Global/verity/issues/3028)) ([4f05bb9](https://github.com/Heey-Global/verity/commit/4f05bb97e1f19a41542b4fa34a413b421d00785f))
* **live:** announce server attention to administrators on a server topic ([#3016](https://github.com/Heey-Global/verity/issues/3016)) ([04f6e3c](https://github.com/Heey-Global/verity/commit/04f6e3c65ee7802af54a9bb4c80e094ab6e73c3b))
* **mcp-apps:** queue app calls and let one approval cover read-only repeats ([#3023](https://github.com/Heey-Global/verity/issues/3023)) ([741be08](https://github.com/Heey-Global/verity/commit/741be0879dd33287c308e05a334ba91a0c67ee36))
* **network-shares:** give agents SMB folders granted per project ([#3015](https://github.com/Heey-Global/verity/issues/3015)) ([9e36826](https://github.com/Heey-Global/verity/commit/9e368263b01bd8b2aa829b9dee915ba7eda169c4))


### Bug Fixes

* **network-shares:** treat a new account as a new target and harden the follow-ups ([#3027](https://github.com/Heey-Global/verity/issues/3027)) ([d917906](https://github.com/Heey-Global/verity/commit/d917906a82c34bd1b069baa10c2c470b45a49cd5))
* **release:** close undeliverable OTA release PRs and surface OTA update status ([#3025](https://github.com/Heey-Global/verity/issues/3025)) ([f336eee](https://github.com/Heey-Global/verity/commit/f336eee52b0dd90384ad20aaf74aa01d21c944d8))

## [4.110.0](https://github.com/Heey-Global/verity/compare/v4.109.0...v4.110.0) (2026-11-27)


### Features

* **dependencies:** share unchanged files between dependency versions ([#3006](https://github.com/Heey-Global/verity/issues/3006)) ([4675d29](https://github.com/Heey-Global/verity/commit/4675d29a58c62d269f5980a1b453020fe073eaec))
* **live:** announce access changes to the person they concern ([#3004](https://github.com/Heey-Global/verity/issues/3004)) ([e95a74f](https://github.com/Heey-Global/verity/commit/e95a74fb35d21a748601af395b151c6fc7ea18e4))
* **live:** announce projects entering and leaving the overview on a collection topic ([#3000](https://github.com/Heey-Global/verity/issues/3000)) ([e70a485](https://github.com/Heey-Global/verity/commit/e70a48581c0fa5daa798a96632b3463c87c946ea))
* **live:** follow Docker's event stream for project sandbox liveness ([#2994](https://github.com/Heey-Global/verity/issues/2994)) ([05322cb](https://github.com/Heey-Global/verity/commit/05322cb5a302535c5c8962bc890af3598b83f766))
* **live:** publish session rows for self-given names and sandbox disconnects ([#3013](https://github.com/Heey-Global/verity/issues/3013)) ([792c6de](https://github.com/Heey-Global/verity/commit/792c6de3a2d4743080b32e652145d4fbb5fe1706))
* **live:** publish the full sandbox update state as sandbox.update ([#2989](https://github.com/Heey-Global/verity/issues/2989)) ([3e8fd6a](https://github.com/Heey-Global/verity/commit/3e8fd6a2c82afb3f4de1d839edbc01b72e8a0a52))
* **server:** warn in the session list when the disk is nearly full ([#3008](https://github.com/Heey-Global/verity/issues/3008)) ([be5eefe](https://github.com/Heey-Global/verity/commit/be5eefe03a165242a8f93ceab39dc83c60482aa5))
* show the server host's CPU, memory and disk below the Home list ([#3009](https://github.com/Heey-Global/verity/issues/3009)) ([b3f6bba](https://github.com/Heey-Global/verity/commit/b3f6bba435ae7e232290e8ba72dec6b6b51a7e52))


### Bug Fixes

* **deps:** update agent clis ([#2836](https://github.com/Heey-Global/verity/issues/2836)) ([bdfd3f3](https://github.com/Heey-Global/verity/commit/bdfd3f3555474653f96c7e3aae26e82722c2bfb8))
* **deps:** update dependency @agentclientprotocol/sdk to v2.9.1 ([#2892](https://github.com/Heey-Global/verity/issues/2892)) ([0817320](https://github.com/Heey-Global/verity/commit/0817320e646b69ba2d3e83b5e5da7dda69092220))
* **mobile:** verify permission before starting a meeting ([#2998](https://github.com/Heey-Global/verity/issues/2998)) ([3d7be2b](https://github.com/Heey-Global/verity/commit/3d7be2b2efda7e23c5369acafca999fcc6fc4084))
* **server:** collect sessions of a busy project and retire merged worktrees ([#3005](https://github.com/Heey-Global/verity/issues/3005)) ([0cc36bf](https://github.com/Heey-Global/verity/commit/0cc36bf2819f86d4da34d5cd263762e665fd0ef5))
* **updater:** start the control-plane database again after a crash ([#3007](https://github.com/Heey-Global/verity/issues/3007)) ([fa556a2](https://github.com/Heey-Global/verity/commit/fa556a293795623aec49b002d68c719cf4c5393c))


### Performance Improvements

* **live:** reuse update checker inspections while Docker's event stream vouches for them ([#2996](https://github.com/Heey-Global/verity/issues/2996)) ([ad3d62c](https://github.com/Heey-Global/verity/commit/ad3d62cc185f769d75e3ee0d4ecd559b892bd1bf))

## [4.109.0](https://github.com/Heey-Global/verity/compare/v4.108.0...v4.109.0) (2026-11-27)


### Features

* **assistant:** decide Verity's handoffs on their card in the panel ([#2976](https://github.com/Heey-Global/verity/issues/2976)) ([b80cef1](https://github.com/Heey-Global/verity/commit/b80cef198a7ffbe3d5511a1f4fbf258d9f217afb))
* **live:** publish release and toolkit drift changes as project events ([#2985](https://github.com/Heey-Global/verity/issues/2985)) ([591b8da](https://github.com/Heey-Global/verity/commit/591b8da67707177a5c8843598bbdbd32c177ffc5))
* **live:** read a pull request fresh when its session is opened ([#2978](https://github.com/Heey-Global/verity/issues/2978)) ([373f2b3](https://github.com/Heey-Global/verity/commit/373f2b323bac523e9cecffe1ce56cc8372750587))


### Bug Fixes

* **lint:** retry memory-exhausted single files without optimized code ([#2980](https://github.com/Heey-Global/verity/issues/2980)) ([19edd26](https://github.com/Heey-Global/verity/commit/19edd26c4e591c8aae2cdff6b247c87815744535))

## [4.108.0](https://github.com/Heey-Global/verity/compare/v4.107.0...v4.108.0) (2026-11-26)


### Features

* **live:** list Home's sessions from the shared overview store ([#2961](https://github.com/Heey-Global/verity/issues/2961)) ([575a33c](https://github.com/Heey-Global/verity/commit/575a33c16b2d47217e69046cac437907785f16d5))
* **live:** publish session status as session.summary events ([#2972](https://github.com/Heey-Global/verity/issues/2972)) ([5d958b7](https://github.com/Heey-Global/verity/commit/5d958b7a6a3f0b0c8b880d346d93145fc2677efd))
* **live:** show the session's pull request and project list from the shared overview store ([#2969](https://github.com/Heey-Global/verity/issues/2969)) ([a29c729](https://github.com/Heey-Global/verity/commit/a29c72908932bbdc0923aafec3b40265009c727e))
* **meetings:** transcribe Attendee audio through Uplink ([110dadf](https://github.com/Heey-Global/verity/commit/110dadfbe4107684624a87b006ee0f53ac2b5b91))


### Bug Fixes

* **secrets:** diagnose failed reusable approvals ([#2960](https://github.com/Heey-Global/verity/issues/2960)) ([92ea475](https://github.com/Heey-Global/verity/commit/92ea475fdf90d17a5355844ead2f365ab6105a99))
* **server:** surface project inquiry refusals ([#2962](https://github.com/Heey-Global/verity/issues/2962)) ([13e063a](https://github.com/Heey-Global/verity/commit/13e063af82dc0535b02768471e73df1a2f66fd35))

## [4.107.0](https://github.com/Heey-Global/verity/compare/v4.106.0...v4.107.0) (2026-11-26)


### Features

* **mobile:** keep session requests in the transcript ([#2945](https://github.com/Heey-Global/verity/issues/2945)) ([65b6d0a](https://github.com/Heey-Global/verity/commit/65b6d0a8e6b507f69a2a52c070b4f9b1ba59e7ed))


### Bug Fixes

* **performance:** reduce polling and unblock branch reads ([#2951](https://github.com/Heey-Global/verity/issues/2951)) ([7288001](https://github.com/Heey-Global/verity/commit/728800100176025e08a250c4a8da80e9acfccbb4))

## [4.106.0](https://github.com/Heey-Global/verity/compare/v4.105.0...v4.106.0) (2026-11-26)


### Features

* **live:** publish pull request status as domain events ([#2936](https://github.com/Heey-Global/verity/issues/2936)) ([de60722](https://github.com/Heey-Global/verity/commit/de60722b8da8c62d4678668d46d797b0e61b1877))


### Bug Fixes

* **mobile:** keep approval buttons reachable above long requests ([#2943](https://github.com/Heey-Global/verity/issues/2943)) ([2561cc0](https://github.com/Heey-Global/verity/commit/2561cc07d251793d96a8d6129bbe8728e0833aec))
* **tasks:** leave dropped and older done tasks out of the default list ([#2935](https://github.com/Heey-Global/verity/issues/2935)) ([099f663](https://github.com/Heey-Global/verity/commit/099f66331ca7a8e4570f823822c8dba8129b9f96))


### Performance Improvements

* **server:** keep background branch reads from blocking open sessions ([#2937](https://github.com/Heey-Global/verity/issues/2937)) ([b621f27](https://github.com/Heey-Global/verity/commit/b621f27e30dd41bb258447e02e46ff3012cad056))

## [4.105.0](https://github.com/Heey-Global/verity/compare/v4.104.0...v4.105.0) (2026-11-26)


### Features

* **live:** domain-event topics on the live connection (protocol 2) ([#2915](https://github.com/Heey-Global/verity/issues/2915)) ([c72309b](https://github.com/Heey-Global/verity/commit/c72309bfbb84e407d3e88cc51d12ce1a1c36a59a))
* **live:** publish answered requests and Quick Actions as domain events ([#2923](https://github.com/Heey-Global/verity/issues/2923)) ([e113832](https://github.com/Heey-Global/verity/commit/e113832566aaddbb110917efad5ef4c8be9d3616))
* **live:** publish sandbox lifecycle, update and project changes as domain events ([#2930](https://github.com/Heey-Global/verity/issues/2930)) ([c5c3e10](https://github.com/Heey-Global/verity/commit/c5c3e10f68b3e20d8b112972ea4295001c94cfd0))


### Bug Fixes

* **dependencies:** reuse bounded activation inventory ([#2924](https://github.com/Heey-Global/verity/issues/2924)) ([c0f08ce](https://github.com/Heey-Global/verity/commit/c0f08cec4119c9fbd36dd2fc70ae55d3bc28a9d3))
* **server:** bound pool waits and log MCP gateway tool calls ([#2929](https://github.com/Heey-Global/verity/issues/2929)) ([8962765](https://github.com/Heey-Global/verity/commit/8962765d9aec038797495db7812112304a794b84))
* **tasks:** load only the tasks a view shows, and only while it is open ([#2928](https://github.com/Heey-Global/verity/issues/2928)) ([b44359b](https://github.com/Heey-Global/verity/commit/b44359b9977a2d26dcd778520294816634bd1e26))

## [4.104.0](https://github.com/Heey-Global/verity/compare/v4.103.1...v4.104.0) (2026-11-25)


### Features

* **server:** count outbound calls per target and cause ([#2910](https://github.com/Heey-Global/verity/issues/2910)) ([7d8c7ca](https://github.com/Heey-Global/verity/commit/7d8c7ca1df5531fb6dcf609b4d5e299e7e5b7837))
* **server:** in-memory server monitoring and diagnostic report ([#2905](https://github.com/Heey-Global/verity/issues/2905)) ([f2febee](https://github.com/Heey-Global/verity/commit/f2febee15153fd1c1561e87971252460acfd3164))


### Bug Fixes

* **dependencies:** report recovery overflow before inventory limits ([#2898](https://github.com/Heey-Global/verity/issues/2898)) ([befd2ab](https://github.com/Heey-Global/verity/commit/befd2ab53d1ee3c473d729669901d9e207b08902))
* **runner:** accept qualified Doppler secret references ([#2913](https://github.com/Heey-Global/verity/issues/2913)) ([b12fd2a](https://github.com/Heey-Global/verity/commit/b12fd2aaf72b7223bec13d83ca077c29a36d8a20))


### Performance Improvements

* **live:** compress and revalidate overview reads, settle Home cards ([#2909](https://github.com/Heey-Global/verity/issues/2909)) ([a8dd0ff](https://github.com/Heey-Global/verity/commit/a8dd0ffec4d3fa8b9cb5f799457780ff2ba954a5))

## [4.103.1](https://github.com/Heey-Global/verity/compare/v4.103.0...v4.103.1) (2026-11-25)


### Bug Fixes

* **doppler:** resolve upgrade follow-ups for approvals, catalogs and managed previews ([#2893](https://github.com/Heey-Global/verity/issues/2893)) ([0704b6c](https://github.com/Heey-Global/verity/commit/0704b6ca7e41a45cc19494c433de5074dba55791))

## [4.103.0](https://github.com/Heey-Global/verity/compare/v4.102.1...v4.103.0) (2026-11-25)


### Features

* **doppler:** support multiple connections and project bindings ([#2885](https://github.com/Heey-Global/verity/issues/2885)) ([cf7bf80](https://github.com/Heey-Global/verity/commit/cf7bf805b056761854ec0ec148b61e747ff39b4d))
* **mockups:** support interactive HTML reviews ([#2865](https://github.com/Heey-Global/verity/issues/2865)) ([127c0be](https://github.com/Heey-Global/verity/commit/127c0be76807ca510ce1b55142344a6ae979ae23))


### Bug Fixes

* **dependencies:** bound native inventory metadata traversal ([#2879](https://github.com/Heey-Global/verity/issues/2879)) ([7b835b5](https://github.com/Heey-Global/verity/commit/7b835b5d5ecbcb9ba55030305498c1b5583a3fb9))
* **deps:** update dependency @devcontainers/cli to v0.91.0 ([#2873](https://github.com/Heey-Global/verity/issues/2873)) ([17a7bfc](https://github.com/Heey-Global/verity/commit/17a7bfc8537249d566d503198df9d4cf5db545f2))
* **deps:** update dependency @fastify/rate-limit to v11.3.0 ([#2874](https://github.com/Heey-Global/verity/issues/2874)) ([7b818db](https://github.com/Heey-Global/verity/commit/7b818dbde9fa95a36961af6ba5da335e0e8c529f))
* **deps:** update dependency @napi-rs/canvas to v1.2.0 ([#2875](https://github.com/Heey-Global/verity/issues/2875)) ([68690fa](https://github.com/Heey-Global/verity/commit/68690fac44030f7af6df259e87c2234c33ca1d01))
* **server:** skip full-history queue for bounded session reads ([#2876](https://github.com/Heey-Global/verity/issues/2876)) ([703c206](https://github.com/Heey-Global/verity/commit/703c2061e798cb4e1a912a6e0dc0e8e09304313d))

## [4.102.1](https://github.com/Heey-Global/verity/compare/v4.102.0...v4.102.1) (2026-11-23)


### Bug Fixes

* **github:** follow repository renames by GitHub repository ID ([#2861](https://github.com/Heey-Global/verity/issues/2861)) ([56300f7](https://github.com/Heey-Global/verity/commit/56300f7a16f4fce640966553e4e69408fb7909d9))

## [4.102.0](https://github.com/Heey-Global/verity/compare/v4.101.0...v4.102.0) (2026-11-23)


### Features

* **mobile:** select multiple recent images in the add menu ([#2858](https://github.com/Heey-Global/verity/issues/2858)) ([373122b](https://github.com/Heey-Global/verity/commit/373122b10d38f1565d5fae671abf2c850e6a84a4))


### Bug Fixes

* **sandbox:** expose capacity lease locks to confined agents ([#2859](https://github.com/Heey-Global/verity/issues/2859)) ([13983b7](https://github.com/Heey-Global/verity/commit/13983b73883aba6730986821601faff3666e95b5))
* **session:** show pull requests across repositories ([#2847](https://github.com/Heey-Global/verity/issues/2847)) ([36c03bc](https://github.com/Heey-Global/verity/commit/36c03bcea2d032d7d0af781ac8b60c980e52c9ec))

## [4.101.0](https://github.com/Heey-Global/verity/compare/v4.100.0...v4.101.0) (2026-11-23)


### Features

* **mobile:** recent images and connector switches in the composer's add menu ([#2812](https://github.com/Heey-Global/verity/issues/2812)) ([f74b5d8](https://github.com/Heey-Global/verity/commit/f74b5d83bf4e9d47c20368b757cefb2dedd41583))
* **team:** add the project Code permission ([#2819](https://github.com/Heey-Global/verity/issues/2819)) ([dcf1a9d](https://github.com/Heey-Global/verity/commit/dcf1a9d1cfdf909c51e1fe7d3b6bc345ca6f170f))
* **team:** address session requests to the person who asked ([#2840](https://github.com/Heey-Global/verity/issues/2840)) ([56ea677](https://github.com/Heey-Global/verity/commit/56ea677902c258a441d6cc44013cce234cf95db2))
* **team:** hold agents and secret approvals to the Code permission ([#2828](https://github.com/Heey-Global/verity/issues/2828)) ([fc28c28](https://github.com/Heey-Global/verity/commit/fc28c28284d3df7bb8184864a9d28f822ade50c0))
* **team:** require the Code permission to add changes to project code ([#2823](https://github.com/Heey-Global/verity/issues/2823)) ([db553e4](https://github.com/Heey-Global/verity/commit/db553e4ac80d6e613a5a8560ff6abfaf3b58ea6b))


### Bug Fixes

* **secrets:** streamline approval cards and continuation in chat ([#2825](https://github.com/Heey-Global/verity/issues/2825)) ([2a280d2](https://github.com/Heey-Global/verity/commit/2a280d2dbe595cb30c73316328bba91817aeb2f7))
* **server:** admit dependency capacity broker requests ([#2844](https://github.com/Heey-Global/verity/issues/2844)) ([61977cb](https://github.com/Heey-Global/verity/commit/61977cb0b88efc325cb684cc09a6a896ece72ee5))

## [4.100.0](https://github.com/Heey-Global/verity/compare/v4.99.4...v4.100.0) (2026-11-22)


### Features

* **mobile:** show session collaboration in the session header ([#2805](https://github.com/Heey-Global/verity/issues/2805)) ([dac29b5](https://github.com/Heey-Global/verity/commit/dac29b52eaa6d5ff1ad88892d3fa89801b51a74b))


### Bug Fixes

* **home:** rank recent sessions by message activity ([#2808](https://github.com/Heey-Global/verity/issues/2808)) ([e70f36f](https://github.com/Heey-Global/verity/commit/e70f36faf7c96689817ee675aee6359902ebcd48))

## [4.99.4](https://github.com/Heey-Global/verity/compare/v4.99.3...v4.99.4) (2026-11-22)


### Bug Fixes

* **egress:** name runtime drift in the controller preflight and stop a failing restore ([#2803](https://github.com/Heey-Global/verity/issues/2803)) ([d1311b4](https://github.com/Heey-Global/verity/commit/d1311b4789b16742f8e2b43c4991cb6b6f545c44))
* **egress:** survive removed bindings at controller start and restore the controller on rollback ([#2801](https://github.com/Heey-Global/verity/issues/2801)) ([10b2a3d](https://github.com/Heey-Global/verity/commit/10b2a3d29ad243e955b410f2ce62460f77a3beb6))

## [4.99.3](https://github.com/Heey-Global/verity/compare/v4.99.2...v4.99.3) (2026-11-22)


### Bug Fixes

* **updater:** keep egress staging failures identifiable by installed updaters ([#2799](https://github.com/Heey-Global/verity/issues/2799)) ([f618979](https://github.com/Heey-Global/verity/commit/f618979a9de23e8229da7fbd7d2549403c526596))

## [4.99.2](https://github.com/Heey-Global/verity/compare/v4.99.1...v4.99.2) (2026-11-22)


### Bug Fixes

* **matrix:** prevent shipping the dependency-cache placeholder ([#2791](https://github.com/Heey-Global/verity/issues/2791)) ([b0a4af0](https://github.com/Heey-Global/verity/commit/b0a4af0509201e31edc04a560370fb140202d3d8))
* **server:** reuse saved secret approvals ([#2795](https://github.com/Heey-Global/verity/issues/2795)) ([0268058](https://github.com/Heey-Global/verity/commit/0268058ca6ae135a3784fdce641afd54e42a1f87))
* **updater:** report retryable egress staging failures ([#2794](https://github.com/Heey-Global/verity/issues/2794)) ([4103e2f](https://github.com/Heey-Global/verity/commit/4103e2f0f89a9dfb3a0c5212e6f603262f381a23))

## [4.99.1](https://github.com/Heey-Global/verity/compare/v4.99.0...v4.99.1) (2026-11-22)


### Bug Fixes

* **build:** handle resolver symlinks in protected builds ([#2776](https://github.com/Heey-Global/verity/issues/2776)) ([c0e6581](https://github.com/Heey-Global/verity/commit/c0e65815df80dbc51eb2d8fb38ac7d5c37a114e5))
* **deps:** update agent clis ([#2783](https://github.com/Heey-Global/verity/issues/2783)) ([0cbde2b](https://github.com/Heey-Global/verity/commit/0cbde2ba4ad3506cffa2e50a4e5f6ea7b7de0476))
* **deps:** update dependency @agentclientprotocol/sdk to v2.8.0 ([#2787](https://github.com/Heey-Global/verity/issues/2787)) ([0682b91](https://github.com/Heey-Global/verity/commit/0682b917110fd4aaa2dd10fe07c21ac7cd9ce81c))
* **deps:** update gvisor runtime to v20261116 ([#2753](https://github.com/Heey-Global/verity/issues/2753)) ([7be0df0](https://github.com/Heey-Global/verity/commit/7be0df0e557fc18517bffe16ec96ca858929abbf))
* **mobile:** keep permission overviews readable and complete ([#2778](https://github.com/Heey-Global/verity/issues/2778)) ([6a8c2bc](https://github.com/Heey-Global/verity/commit/6a8c2bc655afd03e10789cbec03a2682d98115dd))
* **relay:** drain queued forge responses before closing tunnels ([#2777](https://github.com/Heey-Global/verity/issues/2777)) ([e028933](https://github.com/Heey-Global/verity/commit/e028933bf43557d481630e8920bf8a969289272d))
* **server:** read Claude's sign-in URL once from its terminal hyperlink ([#2770](https://github.com/Heey-Global/verity/issues/2770)) ([9c222bd](https://github.com/Heey-Global/verity/commit/9c222bdeae5a3732ff7a63363e8e64bf5b4401fe))
* **server:** verify rebuild snapshot inputs before sandbox setup ([#2772](https://github.com/Heey-Global/verity/issues/2772)) ([644e219](https://github.com/Heey-Global/verity/commit/644e2191d8bd66c4016895e45d46be704feb9a27))
* **storage:** coordinate durable dependency capacity reservations ([#2779](https://github.com/Heey-Global/verity/issues/2779)) ([3d2be3e](https://github.com/Heey-Global/verity/commit/3d2be3eaef01e05772c29b2a68775b00293dbeb4))
* **storage:** protect recovery data and bound dependency copies ([#2765](https://github.com/Heey-Global/verity/issues/2765)) ([f4b0d28](https://github.com/Heey-Global/verity/commit/f4b0d2811d289275284f1151ea813c18a7e73231))

## [4.99.0](https://github.com/Heey-Global/verity/compare/v4.98.0...v4.99.0) (2026-11-21)


### Features

* **assistant:** explain how to grant the assistant a project ([#2756](https://github.com/Heey-Global/verity/issues/2756)) ([767ba5a](https://github.com/Heey-Global/verity/commit/767ba5ab0e229c9ca23f6826c716ca26d461017a))
* **assistant:** read back the outcome of the assistant's own handoffs ([#2759](https://github.com/Heey-Global/verity/issues/2759)) ([4c6f844](https://github.com/Heey-Global/verity/commit/4c6f844fb9367cfe85817b8e9fe574b5a360be7e))
* **assistant:** report delegated session results back to the assistant ([#2758](https://github.com/Heey-Global/verity/issues/2758)) ([33ac61b](https://github.com/Heey-Global/verity/commit/33ac61b08d7527e9b33bd9ec4b92092b1592f753))
* **knowledge:** manage Shared and project knowledge in one file explorer ([#2740](https://github.com/Heey-Global/verity/issues/2740)) ([f68bbb6](https://github.com/Heey-Global/verity/commit/f68bbb6c4f6de5166bff135134e93e537fe40736))
* **projects:** require consent before delivering project inquiries ([d3621b6](https://github.com/Heey-Global/verity/commit/d3621b676dad56264b00f95a5da88979f37d724a))
* **qa:** give every coding project its own QA role ([#2762](https://github.com/Heey-Global/verity/issues/2762)) ([442934b](https://github.com/Heey-Global/verity/commit/442934b47b7fc795627ec4932b4e81d5ebac76a7))
* **sessions:** coordinate linked sessions from chat ([#2739](https://github.com/Heey-Global/verity/issues/2739)) ([cc20fec](https://github.com/Heey-Global/verity/commit/cc20feceaa021250765d4fb3adc227cfc5817df7))


### Bug Fixes

* **approvals:** persist pending firewall and secret requests ([#2738](https://github.com/Heey-Global/verity/issues/2738)) ([5668d42](https://github.com/Heey-Global/verity/commit/5668d42743f277465dff58dcd451cd9a4dd0e463))
* **deps:** restore compatible patched plist parser ([#2761](https://github.com/Heey-Global/verity/issues/2761)) ([bcdeb7c](https://github.com/Heey-Global/verity/commit/bcdeb7cf5118f8775830f96ebe8eed1afd205c0c))
* **deps:** update agent clis ([#2752](https://github.com/Heey-Global/verity/issues/2752)) ([a503c63](https://github.com/Heey-Global/verity/commit/a503c633b1e806ecccf2e5ed96b658dbe10cba73))
* **deps:** update dependency minimatch to v11.0.9 ([#2749](https://github.com/Heey-Global/verity/issues/2749)) ([388f724](https://github.com/Heey-Global/verity/commit/388f724aa48d73ce63d4fb6a85819769ca28b441))
* **forge:** refuse pull request merges from every sandbox ([#2764](https://github.com/Heey-Global/verity/issues/2764)) ([e19d9a1](https://github.com/Heey-Global/verity/commit/e19d9a1f5b34276b8ee194990bb2c92732d38463))
* **mcp-apps:** serve isolated documents outside the parent CSP ([#2744](https://github.com/Heey-Global/verity/issues/2744)) ([a46a824](https://github.com/Heey-Global/verity/commit/a46a8245bd094999408edd50269c3d6fbf7cbbe5))
* **server:** admit protected build packet authority and roll back failed preparation ([#2741](https://github.com/Heey-Global/verity/issues/2741)) ([d96b12b](https://github.com/Heey-Global/verity/commit/d96b12b055950d5691975aa16c6b19b97c7bdee8))
* **server:** keep GitHub polling within the shared App rate limit ([#2757](https://github.com/Heey-Global/verity/issues/2757)) ([83b7e74](https://github.com/Heey-Global/verity/commit/83b7e74df3609f4a1fab0024351939f661a501ac))
* **server:** recover failed sandbox replacements and normalize build modes ([#2745](https://github.com/Heey-Global/verity/issues/2745)) ([6bee42d](https://github.com/Heey-Global/verity/commit/6bee42d37b51005e6cea35731b5566f60bb8ecd2))
* **sessions:** use visible names in handoff choices and approvals ([#2755](https://github.com/Heey-Global/verity/issues/2755)) ([e23eb56](https://github.com/Heey-Global/verity/commit/e23eb56f67a636624c2680d948e4c89bfab3f570))

## [4.98.0](https://github.com/Heey-Global/verity/compare/v4.97.2...v4.98.0) (2026-11-20)


### Features

* **mobile:** make the floating V the only way to Verity and open Shared knowledge from Home ([#2725](https://github.com/Heey-Global/verity/issues/2725)) ([67808b3](https://github.com/Heey-Global/verity/commit/67808b3184ce31e03436c53b336d1b6c005f82c9))
* **mobile:** open linked sessions from header chips ([#2722](https://github.com/Heey-Global/verity/issues/2722)) ([b23965c](https://github.com/Heey-Global/verity/commit/b23965ca0a0b9b890506104127930e67c4f707e9))


### Bug Fixes

* **preview:** detect web services before offering previews ([#2727](https://github.com/Heey-Global/verity/issues/2727)) ([dc3d705](https://github.com/Heey-Global/verity/commit/dc3d7057b865ffc82eb499bcb6b268189c609c14))
* **release:** preserve and recover mobile OTA production proposals ([#2730](https://github.com/Heey-Global/verity/issues/2730)) ([976d6cc](https://github.com/Heey-Global/verity/commit/976d6ccc36924cb0be1c9dca433043d19853af0c))
* **toolkit:** resolve npm project roots that npm masks as secrets ([#2718](https://github.com/Heey-Global/verity/issues/2718)) ([eaf5528](https://github.com/Heey-Global/verity/commit/eaf5528e5c7d94ac55ffcd9ecfec56484182e010))

## [4.97.2](https://github.com/Heey-Global/verity/compare/v4.97.1...v4.97.2) (2026-11-19)


### Bug Fixes

* **mcp:** reach tailnet and private MCP servers and explain setup failures ([#2704](https://github.com/Heey-Global/verity/issues/2704)) ([0ca6992](https://github.com/Heey-Global/verity/commit/0ca6992601f127da47e403568af432801d8a807d))
* **server:** return published session progress to Verity Control ([#2709](https://github.com/Heey-Global/verity/issues/2709)) ([9d3bcc1](https://github.com/Heey-Global/verity/commit/9d3bcc12d8a7978a4deb2a9811d3084258e16290))

## [4.97.1](https://github.com/Heey-Global/verity/compare/v4.97.0...v4.97.1) (2026-11-19)


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v2.7.0 ([#2692](https://github.com/Heey-Global/verity/issues/2692)) ([5acf3b5](https://github.com/Heey-Global/verity/commit/5acf3b5b8946d3bd36b685936d00ac422b26ffdf))
* **sandbox:** provide pnpm and yarn through pinned Corepack ([#2689](https://github.com/Heey-Global/verity/issues/2689)) ([26db6fa](https://github.com/Heey-Global/verity/commit/26db6fa44dced309721d1d067ea9bf4a03842d57))

## [4.97.0](https://github.com/Heey-Global/verity/compare/v4.96.0...v4.97.0) (2026-11-18)


### Features

* **dependencies:** share unchanged dependency files across sessions ([#2683](https://github.com/Heey-Global/verity/issues/2683)) ([0f77af5](https://github.com/Heey-Global/verity/commit/0f77af568277f8155c8d2cf534f7f40d0a7a802d))


### Bug Fixes

* **dependencies:** discard activated trees unchanged since activation ([#2675](https://github.com/Heey-Global/verity/issues/2675)) ([f0d8b6a](https://github.com/Heey-Global/verity/commit/f0d8b6a77fb73319196b632709105a032f18fa5a))
* **server:** fetch the pinned anchor image before protected builds ([#2678](https://github.com/Heey-Global/verity/issues/2678)) ([f94fbdb](https://github.com/Heey-Global/verity/commit/f94fbdbbfa5cfc5ffc393997486cdf6e0bdcae2f))
* **server:** wake sleeping projects for session handoffs ([#2684](https://github.com/Heey-Global/verity/issues/2684)) ([4da47ba](https://github.com/Heey-Global/verity/commit/4da47ba42b3fb9e925f4b19b8ea4197f69597e9d))
* **team:** report missing team sharing instead of waiting for a link forever ([#2686](https://github.com/Heey-Global/verity/issues/2686)) ([336a83d](https://github.com/Heey-Global/verity/commit/336a83d07e66654e4b866649bda2231289be32e8))

## [4.96.0](https://github.com/Heey-Global/verity/compare/v4.95.1...v4.96.0) (2026-11-17)


### Features

* **server:** report the data volume breakdown in capacity messages ([#2651](https://github.com/Heey-Global/verity/issues/2651)) ([215b51b](https://github.com/Heey-Global/verity/commit/215b51bca99a151c3c58dbb858ab87f7bef34024))


### Bug Fixes

* **deps:** update agent clis ([#2650](https://github.com/Heey-Global/verity/issues/2650)) ([85659c1](https://github.com/Heey-Global/verity/commit/85659c1c6c968745cd1456f437005a43dcdee701))
* **deps:** update dependency fast-xml-parser to v5.12.1 ([#2648](https://github.com/Heey-Global/verity/issues/2648)) ([962ebf5](https://github.com/Heey-Global/verity/commit/962ebf52295d7819418e1b9df67400797c280050))
* **server:** stop reporting maintenance locks as running sessions ([#2659](https://github.com/Heey-Global/verity/issues/2659)) ([d981f8f](https://github.com/Heey-Global/verity/commit/d981f8f70501e7075aafd613b49131fb3a3ff211))
* **settings:** consolidate AI accounts without reconnecting ([#2637](https://github.com/Heey-Global/verity/issues/2637)) ([0a6bc82](https://github.com/Heey-Global/verity/commit/0a6bc8267d8ab7bcd8de8a7c3ac0dee12f76be56))
* **storage:** bound preserved dependency copies and Egress stages and bundles ([#2644](https://github.com/Heey-Global/verity/issues/2644)) ([f8a0b4f](https://github.com/Heey-Global/verity/commit/f8a0b4fdd850fdc9022cfe6796e84378bceda390))

## [4.95.1](https://github.com/Heey-Global/verity/compare/v4.95.0...v4.95.1) (2026-11-16)


### Bug Fixes

* **deps:** update agent clis ([#2609](https://github.com/Heey-Global/verity/issues/2609)) ([0f016cb](https://github.com/Heey-Global/verity/commit/0f016cbff56b5019463e63cbc55e9a4371f8d95c))
* **deps:** update dependency @napi-rs/canvas to v1.1.1 ([#2610](https://github.com/Heey-Global/verity/issues/2610)) ([21d8062](https://github.com/Heey-Global/verity/commit/21d8062d95afcc0d10e37b15d10b791825616345))
* **deps:** update dependency kysely to v0.29.9 ([#2611](https://github.com/Heey-Global/verity/issues/2611)) ([96066e3](https://github.com/Heey-Global/verity/commit/96066e3d7d3e159a439c8adbbe1dd945b2c12584))
* **deps:** update dependency ws to v8.23.0 ([#2614](https://github.com/Heey-Global/verity/issues/2614)) ([a6e4d5f](https://github.com/Heey-Global/verity/commit/a6e4d5f6f77c391d7e3a0f94661688c33658190f))
* **forge:** coalesce PR polling and honor recovery deadlines ([#2617](https://github.com/Heey-Global/verity/issues/2617)) ([e2d9551](https://github.com/Heey-Global/verity/commit/e2d95519a9ab91b120a1c177251e0cec814d2ef8))
* **forge:** suspend background PR work for paused projects ([#2626](https://github.com/Heey-Global/verity/issues/2626)) ([666603e](https://github.com/Heey-Global/verity/commit/666603e4e436b32528fcb72e5eccf11b4be7053f))
* **sandbox:** recover services across nightly and manual updates ([#2623](https://github.com/Heey-Global/verity/issues/2623)) ([1638a2e](https://github.com/Heey-Global/verity/commit/1638a2e2a41b86ee49d753af98bd9d5daff43e8a))
* **server:** enforce member isolation across models and credentials ([#2618](https://github.com/Heey-Global/verity/issues/2618)) ([44af8a8](https://github.com/Heey-Global/verity/commit/44af8a8f1fc4e694c4057aaeeda83d0b3f05d950))
* **server:** restore missing code workspaces before session turns ([#2619](https://github.com/Heey-Global/verity/issues/2619)) ([8f7d296](https://github.com/Heey-Global/verity/commit/8f7d29614f18918304550becbaecd89904ec55b2))
* **team:** bound join admission and preserve replay credentials ([#2625](https://github.com/Heey-Global/verity/issues/2625)) ([3e4934c](https://github.com/Heey-Global/verity/commit/3e4934ce3bc154414d9b9883b8f28127c15d9570))
* **team:** persist app access before completing project joins ([#2629](https://github.com/Heey-Global/verity/issues/2629)) ([5f85785](https://github.com/Heey-Global/verity/commit/5f8578554f28cc1d04442189c7e07b9b4a4487b1))

## [4.95.0](https://github.com/Heey-Global/verity/compare/v4.94.0...v4.95.0) (2026-11-15)


### Features

* project team invitations and per-person execution ([#2579](https://github.com/Heey-Global/verity/issues/2579)) ([ef49ce4](https://github.com/Heey-Global/verity/commit/ef49ce466a6caeb2309b81cc6f6e03ac1a9c539f))


### Bug Fixes

* **deps:** update dependency @openai/codex to v0.167.2 ([#2584](https://github.com/Heey-Global/verity/issues/2584)) ([4b8a606](https://github.com/Heey-Global/verity/commit/4b8a6068b6b0adb6bb90068aad522beb626e3ac2))
* **deps:** update dependency minimatch to v11.0.8 ([#2585](https://github.com/Heey-Global/verity/issues/2585)) ([bf4396a](https://github.com/Heey-Global/verity/commit/bf4396aa261aff5c351e66e7fc869aee8252df0d))
* **deps:** update dependency sanitize-html to v2.18.2 ([#2586](https://github.com/Heey-Global/verity/issues/2586)) ([9c4f3d2](https://github.com/Heey-Global/verity/commit/9c4f3d2c929c43df9a94f5fd43ef8eb48940447c))
* **deps:** update gvisor runtime to v20261109 ([#2589](https://github.com/Heey-Global/verity/issues/2589)) ([0abbf93](https://github.com/Heey-Global/verity/commit/0abbf938a255c32ebd4cd4d8ce336fbfe38c2cf9))
* **mobile:** end a live meeting on the server when its recorder cannot stop it ([#2596](https://github.com/Heey-Global/verity/issues/2596)) ([785ce7d](https://github.com/Heey-Global/verity/commit/785ce7ddc89d24734714f6a11a6925b9f2da1cdd))
* **mobile:** end live meetings whose recording device is gone ([#2592](https://github.com/Heey-Global/verity/issues/2592)) ([daf328f](https://github.com/Heey-Global/verity/commit/daf328f541c0436707593c20fddb482a70263356))
* **sandbox:** repair clones whose shared config names a session worktree ([#2580](https://github.com/Heey-Global/verity/issues/2580)) ([17c59ca](https://github.com/Heey-Global/verity/commit/17c59caa72c9c596a16b390fa55332e4b0db0ba3))

## [4.94.0](https://github.com/Heey-Global/verity/compare/v4.93.0...v4.94.0) (2026-11-14)


### Features

* **preview-tunnel:** relay namespaced app cookies through online shares ([#2559](https://github.com/Heey-Global/verity/issues/2559)) ([9843b62](https://github.com/Heey-Global/verity/commit/9843b6264ecc9a178431b9c8f2615112409f2e70))


### Bug Fixes

* **deps:** update agent clis ([#2566](https://github.com/Heey-Global/verity/issues/2566)) ([eff01ad](https://github.com/Heey-Global/verity/commit/eff01ad4802b2c875c4a71bd889528bba939b7cd))
* **deps:** update dependency @agentclientprotocol/sdk to v2.6.0 ([#2567](https://github.com/Heey-Global/verity/issues/2567)) ([62fc99b](https://github.com/Heey-Global/verity/commit/62fc99b88ba3c4f31b7c292119b73cd390780d97))
* **deps:** update dependency minimatch to v11.0.7 ([#2564](https://github.com/Heey-Global/verity/issues/2564)) ([d69ce10](https://github.com/Heey-Global/verity/commit/d69ce10cadd200a05d387b17e4f11e7b0d90f6d3))
* **events:** render choices when several options are recommended ([#2570](https://github.com/Heey-Global/verity/issues/2570)) ([649d61f](https://github.com/Heey-Global/verity/commit/649d61fafaddf3689ae7648ca221511159ad3c43))
* **sandbox:** prepare dependencies in repositories opened into a session ([#2572](https://github.com/Heey-Global/verity/issues/2572)) ([e0cb8a3](https://github.com/Heey-Global/verity/commit/e0cb8a31fcd2639e416a8c0e7aa7e12dbcb4dc68))
* **self-update:** exercise project egress admission in the live smoke ([#2569](https://github.com/Heey-Global/verity/issues/2569)) ([946eecf](https://github.com/Heey-Global/verity/commit/946eecfad0333e894982ccfee06d54f9db132405))
* **server:** keep module clones alive through slow broker re-checks ([#2561](https://github.com/Heey-Global/verity/issues/2561)) ([e619d2d](https://github.com/Heey-Global/verity/commit/e619d2d14d469f2cc712fee50dacc3862a416789))
* **session:** keep Claude turns open while background work runs ([#2571](https://github.com/Heey-Global/verity/issues/2571)) ([4eb7026](https://github.com/Heey-Global/verity/commit/4eb7026ea62e14fa376d258fc4eee94a45df24e3))

## [4.93.0](https://github.com/Heey-Global/verity/compare/v4.92.0...v4.93.0) (2026-11-13)


### Features

* **meetings:** show online join progress and fix stale meeting state ([#2554](https://github.com/Heey-Global/verity/issues/2554)) ([539d90d](https://github.com/Heey-Global/verity/commit/539d90d2112effb8f8aa5e43e06509230ca48f1a))


### Bug Fixes

* reuse dependency inventories, speed up release-age verification and size CI lint workers ([#2549](https://github.com/Heey-Global/verity/issues/2549)) ([9476702](https://github.com/Heey-Global/verity/commit/9476702cc4e3e17a2834ee38df47952195a98f70))
* **server:** keep sleeping projects wakeable when their relay is gone ([#2550](https://github.com/Heey-Global/verity/issues/2550)) ([da10f7f](https://github.com/Heey-Global/verity/commit/da10f7f781f842ca6b3b2380f269d6f8d59c5144))


### Performance Improvements

* **lint:** lint CI groups of up to 192 files with one shared type program ([#2557](https://github.com/Heey-Global/verity/issues/2557)) ([4b44d9d](https://github.com/Heey-Global/verity/commit/4b44d9dfec8cd9ae9bd78630a7b64ab626400da0))

## [4.92.0](https://github.com/Heey-Global/verity/compare/v4.91.1...v4.92.0) (2026-11-12)


### Features

* **mobile:** unify project card states and agent marks ([#2534](https://github.com/Heey-Global/verity/issues/2534)) ([1e9ee51](https://github.com/Heey-Global/verity/commit/1e9ee51c65d48ea344b5d351bd98e112e77cfebf))


### Bug Fixes

* **deps:** update dependency ws to v8.22.2 ([#2530](https://github.com/Heey-Global/verity/issues/2530)) ([15ea612](https://github.com/Heey-Global/verity/commit/15ea612851349bf21dfc67e9d88298d8b651e6ee))
* **meetings:** recover stalled finalization and serialize model loading ([#2535](https://github.com/Heey-Global/verity/issues/2535)) ([e657b61](https://github.com/Heey-Global/verity/commit/e657b61a4ec4c4a53df84673c86b06604e43460a))
* **sandbox:** resume automatic repairs without interrupting active work ([#2536](https://github.com/Heey-Global/verity/issues/2536)) ([1711810](https://github.com/Heey-Global/verity/commit/171181013a97c4b3d410906e698bc33f5fa6c90e))

## [4.91.1](https://github.com/Heey-Global/verity/compare/v4.91.0...v4.91.1) (2026-11-12)


### Bug Fixes

* **mobile:** detect one-way upstream stalls and recheck remembered direct routes ([#2521](https://github.com/Heey-Global/verity/issues/2521)) ([1485808](https://github.com/Heey-Global/verity/commit/1485808dcfea58e87570363b915d5636e97d56dc))
* **preview:** preserve valid shares across control interruptions ([#2523](https://github.com/Heey-Global/verity/issues/2523)) ([871d3cf](https://github.com/Heey-Global/verity/commit/871d3cf853686bd7e824c8097f804739bf7bee8e))
* **secrets:** explain common Secret Run argument rejections ([#2526](https://github.com/Heey-Global/verity/issues/2526)) ([ff8b290](https://github.com/Heey-Global/verity/commit/ff8b290f3accf18b1d872ea739aafbc62de028c5))

## [4.91.0](https://github.com/Heey-Global/verity/compare/v4.90.6...v4.91.0) (2026-11-11)


### Features

* **claude:** replace Fable 5.1 with Fable 5.2 ([#2514](https://github.com/Heey-Global/verity/issues/2514)) ([3a38c5c](https://github.com/Heey-Global/verity/commit/3a38c5c0b6b9287221095c50d2bf2de916c4a0eb))
* **preview:** expose connector send-path diagnostics ([#2520](https://github.com/Heey-Global/verity/issues/2520)) ([21e83b1](https://github.com/Heey-Global/verity/commit/21e83b10ed20bd3a0f3d354e143c30c9d540dbfb))


### Bug Fixes

* **dependencies:** support workspace-nested packages in central inventory ([#2515](https://github.com/Heey-Global/verity/issues/2515)) ([beec577](https://github.com/Heey-Global/verity/commit/beec57796bcf55fd8a44fdcb9b732b8a7f9435f5))
* **server:** retry protected build containment after fence failures ([#2519](https://github.com/Heey-Global/verity/issues/2519)) ([d4276c1](https://github.com/Heey-Global/verity/commit/d4276c14aff91c4dcc7ece9e8ad8298b4cb687d0))

## [4.90.6](https://github.com/Heey-Global/verity/compare/v4.90.5...v4.90.6) (2026-11-11)


### Bug Fixes

* **server:** free idle sessions' private dependencies and make collection observable ([#2510](https://github.com/Heey-Global/verity/issues/2510)) ([de797aa](https://github.com/Heey-Global/verity/commit/de797aa80192ad29be69edce80f130f840d04fac))

## [4.90.5](https://github.com/Heey-Global/verity/compare/v4.90.4...v4.90.5) (2026-11-11)


### Bug Fixes

* **sandbox:** stop session deletion from scaling with turn history ([#2499](https://github.com/Heey-Global/verity/issues/2499)) ([43a9253](https://github.com/Heey-Global/verity/commit/43a9253411429cd3abfa4f692b4139097f0bdd19))
* **server:** collect idle session worktrees while another session serves ([#2500](https://github.com/Heey-Global/verity/issues/2500)) ([d029024](https://github.com/Heey-Global/verity/commit/d029024792cc685f15ac2a113ae6fe7bb943f167))
* **server:** let a maintenance image download finish after its caller gives up ([#2506](https://github.com/Heey-Global/verity/issues/2506)) ([7d510bd](https://github.com/Heey-Global/verity/commit/7d510bdcce2c0e7fead8e05f48c13c20fa48b27f))
* **server:** reclaim build capacity without the full maintenance pass ([#2504](https://github.com/Heey-Global/verity/issues/2504)) ([293a6a3](https://github.com/Heey-Global/verity/commit/293a6a3f10140278160a8d42951617ae61a70699))
* **server:** remove preserved dependency copies that hold no local edits ([#2505](https://github.com/Heey-Global/verity/issues/2505)) ([663549b](https://github.com/Heey-Global/verity/commit/663549b30fd5fe93311c8419f8e752031baa7eb8))
* **server:** report sandbox update attempts truthfully and back off failed recreates ([#2498](https://github.com/Heey-Global/verity/issues/2498)) ([c4c2f9c](https://github.com/Heey-Global/verity/commit/c4c2f9cd95cf45a5a903661ae576eb6fb0b9e4b0))

## [4.90.4](https://github.com/Heey-Global/verity/compare/v4.90.3...v4.90.4) (2026-11-10)


### Bug Fixes

* **deps:** update agent clis ([#2490](https://github.com/Heey-Global/verity/issues/2490)) ([ba95874](https://github.com/Heey-Global/verity/commit/ba9587466ea1f2a343ce919da1897e180f553000))
* **deps:** update dependency @agentclientprotocol/sdk to v2.5.0 ([#2491](https://github.com/Heey-Global/verity/issues/2491)) ([d20ee43](https://github.com/Heey-Global/verity/commit/d20ee43e7da2d346aaa78753d8e44539ac27d92a))
* **server:** wait for the Runner supervisor's session-home deletion budget ([#2497](https://github.com/Heey-Global/verity/issues/2497)) ([4a8979a](https://github.com/Heey-Global/verity/commit/4a8979a077b29c940733ba542d822d1efc74629d))

## [4.90.3](https://github.com/Heey-Global/verity/compare/v4.90.2...v4.90.3) (2026-11-10)


### Bug Fixes

* **server:** recover protected build cleanup and held build reservations ([#2492](https://github.com/Heey-Global/verity/issues/2492)) ([53cab7e](https://github.com/Heey-Global/verity/commit/53cab7e6525a22ef8be5b009dc78c26f98d1a27f))

## [4.90.2](https://github.com/Heey-Global/verity/compare/v4.90.1...v4.90.2) (2026-11-10)


### Bug Fixes

* **agents:** explain multi-repository session workflows ([#2481](https://github.com/Heey-Global/verity/issues/2481)) ([67a66e2](https://github.com/Heey-Global/verity/commit/67a66e2970831114dfe642fe95666a065e5a6db0))
* **sandbox:** recognize pnpm multi-document lockfiles ([#2482](https://github.com/Heey-Global/verity/issues/2482)) ([90f3969](https://github.com/Heey-Global/verity/commit/90f39690c4253e9fd2d92acd6ac16225fa5ee27e))

## [4.90.1](https://github.com/Heey-Global/verity/compare/v4.90.0...v4.90.1) (2026-11-10)


### Bug Fixes

* **deps:** update dependency @opencode/cli to v2.2.6 ([#2478](https://github.com/Heey-Global/verity/issues/2478)) ([59286bd](https://github.com/Heey-Global/verity/commit/59286bdb894673c24c381bb0578a00c29dc796b8))
* **release:** bind native production approval to built source ([#2480](https://github.com/Heey-Global/verity/issues/2480)) ([ee8f2c3](https://github.com/Heey-Global/verity/commit/ee8f2c361279425400b654e991b129b4cad4ef0b))
* **server:** retain protected build image authority across updates ([#2476](https://github.com/Heey-Global/verity/issues/2476)) ([981429b](https://github.com/Heey-Global/verity/commit/981429bf5fbe2085a61d34e0cbd7c33960ca120b))

## [4.90.0](https://github.com/Heey-Global/verity/compare/v4.89.1...v4.90.0) (2026-11-09)


### Features

* **projects:** add independent names and inline profile editing ([#2462](https://github.com/Heey-Global/verity/issues/2462)) ([7b495e9](https://github.com/Heey-Global/verity/commit/7b495e944a8dbaf6c46b6db89a3623debc7e7b73))


### Bug Fixes

* **release:** retain original identity after empty duplicate merges ([#2467](https://github.com/Heey-Global/verity/issues/2467)) ([4a9e658](https://github.com/Heey-Global/verity/commit/4a9e658293efb77c72f2d6325f94b35d8e588023))
* **release:** retain registered identities after empty duplicate merges ([#2466](https://github.com/Heey-Global/verity/issues/2466)) ([668fbcf](https://github.com/Heey-Global/verity/commit/668fbcf1bd3481a3077fd66dc441544bf9e3b7bb))
* **server:** recover interrupted protected build records on startup ([#2464](https://github.com/Heey-Global/verity/issues/2464)) ([965fc21](https://github.com/Heey-Global/verity/commit/965fc21bf74186fd09edaaffa9eb5ee4f321488d))
* **server:** require persisted startup state before releasing legacy build storage ([#2460](https://github.com/Heey-Global/verity/issues/2460)) ([01ed359](https://github.com/Heey-Global/verity/commit/01ed3594a8bc98824e3961583538d20072fb4b10))
* **storage:** bound failed cache helper retention ([#2468](https://github.com/Heey-Global/verity/issues/2468)) ([5988228](https://github.com/Heey-Global/verity/commit/5988228da966414a4a59c267dad674e0ca01ef78))

## [4.89.1](https://github.com/Heey-Global/verity/compare/v4.89.0...v4.89.1) (2026-11-09)


### Bug Fixes

* **deps:** prepare verified npm inventories centrally ([#2457](https://github.com/Heey-Global/verity/issues/2457)) ([3f947f0](https://github.com/Heey-Global/verity/commit/3f947f054918b1b9d541c693d21bf99aec8777ed))
* **deps:** update agent clis ([#2448](https://github.com/Heey-Global/verity/issues/2448)) ([931eba4](https://github.com/Heey-Global/verity/commit/931eba4d760ef031a9a199758d5f1809e66632c1))
* **deps:** update dependency minimatch to v11.0.5 ([#2445](https://github.com/Heey-Global/verity/issues/2445)) ([b6bb6ad](https://github.com/Heey-Global/verity/commit/b6bb6ad5e1bbe4ff5669f2880b342e0f3d44e8da))
* **server:** harden protected build recovery after review ([#2458](https://github.com/Heey-Global/verity/issues/2458)) ([8446808](https://github.com/Heey-Global/verity/commit/8446808291b484b335413279bd5b0c3492d1bb02))
* **server:** make cut-off secret runs discoverable ([#2453](https://github.com/Heey-Global/verity/issues/2453)) ([31b93ae](https://github.com/Heey-Global/verity/commit/31b93aebb2404a6e41f38021546eeffe0a08092c))
* **server:** recover protected builds, build reservations and maintenance helpers ([#2454](https://github.com/Heey-Global/verity/issues/2454)) ([fdfcf06](https://github.com/Heey-Global/verity/commit/fdfcf067d2d006f44b3bcbf0512246468390a78e))
* **server:** simplify cache helpers and recover failed launches ([#2456](https://github.com/Heey-Global/verity/issues/2456)) ([a472bf3](https://github.com/Heey-Global/verity/commit/a472bf3cc0674b69e29dc1924316b8281390c7bd))

## [4.89.0](https://github.com/Heey-Global/verity/compare/v4.88.0...v4.89.0) (2026-11-08)


### Features

* **knowledge:** rename Sources entries and share swipe actions across lists ([#2434](https://github.com/Heey-Global/verity/issues/2434)) ([9ae4c6b](https://github.com/Heey-Global/verity/commit/9ae4c6b21f0e382a06a142485134532c0420dc88))


### Bug Fixes

* **deps:** verify npm release age and reuse session installations ([#2440](https://github.com/Heey-Global/verity/issues/2440)) ([0f1cbe1](https://github.com/Heey-Global/verity/commit/0f1cbe1bc967ba2a5b4f7d72cc51d80fd64b547b))
* **server:** reclaim abandoned project networks safely ([#2441](https://github.com/Heey-Global/verity/issues/2441)) ([60ff9bb](https://github.com/Heey-Global/verity/commit/60ff9bb401ff0f733bc1b67c65cf1b04bd39b1b5))
* **server:** wait for sandbox agent connections before starting a turn ([#2432](https://github.com/Heey-Global/verity/issues/2432)) ([e4f2cfe](https://github.com/Heey-Global/verity/commit/e4f2cfeeb7c5b8715b084605128d0231aeaa280d))

## [4.88.0](https://github.com/Heey-Global/verity/compare/v4.87.0...v4.88.0) (2026-11-08)


### Features

* **wiki:** run Wiki maintenance when something new happened ([#2423](https://github.com/Heey-Global/verity/issues/2423)) ([9e49efa](https://github.com/Heey-Global/verity/commit/9e49efab816364fe05bd52723d3063fa1826c703))


### Bug Fixes

* **egress:** recover inventory leases and protected build cleanup ([#2426](https://github.com/Heey-Global/verity/issues/2426)) ([e68f018](https://github.com/Heey-Global/verity/commit/e68f0185fe028dec558f97fe5d3e3ca818cd83a8))
* **wiki:** restrict maintenance to Verity tools across backends ([#2428](https://github.com/Heey-Global/verity/issues/2428)) ([00fcae0](https://github.com/Heey-Global/verity/commit/00fcae027545df6263e41a3453e25b700e687358))

## [4.87.0](https://github.com/Heey-Global/verity/compare/v4.86.0...v4.87.0) (2026-11-08)


### Features

* **knowledge:** let agents propose Wiki changes for review ([#2412](https://github.com/Heey-Global/verity/issues/2412)) ([0d61e4f](https://github.com/Heey-Global/verity/commit/0d61e4fedf2f34da808f7bf0dc82f485d7431322))
* **knowledge:** let the Wiki explain itself and set it up with the user ([#2404](https://github.com/Heey-Global/verity/issues/2404)) ([36f082e](https://github.com/Heey-Global/verity/commit/36f082e2f45f82d48b160b8d3bd6cde869992c08))
* **knowledge:** note what a project's Wiki may need to reflect ([#2411](https://github.com/Heey-Global/verity/issues/2411)) ([4a117a6](https://github.com/Heey-Global/verity/commit/4a117a6c7288c77b6506cf08e841b6586118a58f))
* **project:** show repositories with their open pull requests ([#2413](https://github.com/Heey-Global/verity/issues/2413)) ([b5e3a69](https://github.com/Heey-Global/verity/commit/b5e3a69eb9ece0b7acab1b7bdd7145ef2e58dcdd))
* **tasks:** list issues of every project repository and hand tasks to Verity ([#2416](https://github.com/Heey-Global/verity/issues/2416)) ([27c28b6](https://github.com/Heey-Global/verity/commit/27c28b69440dda0b5d3da6964dd5d428b1d68aa9))


### Bug Fixes

* **session:** wait for reviews and tests before ending turns ([#2417](https://github.com/Heey-Global/verity/issues/2417)) ([7780f5f](https://github.com/Heey-Global/verity/commit/7780f5f1afa4d7b212c0e59cd5694887b1d0aaa2))
* **watch:** preserve original logo and reduce voice delivery latency ([#2419](https://github.com/Heey-Global/verity/issues/2419)) ([71f3ab0](https://github.com/Heey-Global/verity/commit/71f3ab0ce6a4bcbb89fe5a17554fa9dceab8effd))

## [4.86.0](https://github.com/Heey-Global/verity/compare/v4.85.0...v4.86.0) (2026-11-08)


### Features

* **files:** unify swipe actions and simplify knowledge navigation ([#2393](https://github.com/Heey-Global/verity/issues/2393)) ([7dd390d](https://github.com/Heey-Global/verity/commit/7dd390d537a9fa404e15d68b2d70d8065e888a14))


### Bug Fixes

* **deps:** update dependency @fastify/websocket to v11.3.7 ([#2397](https://github.com/Heey-Global/verity/issues/2397)) ([d8c8b56](https://github.com/Heey-Global/verity/commit/d8c8b56c856c5272e8c233244307ba47db602794))
* **deps:** update dependency graphql to v17.1.0 ([#2399](https://github.com/Heey-Global/verity/issues/2399)) ([c78e43b](https://github.com/Heey-Global/verity/commit/c78e43b1b51a9281e2d408dff5a7e191109cc08e))
* **deps:** update dependency sigstore to v5.0.1 ([#2398](https://github.com/Heey-Global/verity/issues/2398)) ([23c34c9](https://github.com/Heey-Global/verity/commit/23c34c917bb8652762cb40e7d7d34fd42a88112f))
* **meetings:** allow early calendar joins and keep link entry above keyboard ([#2389](https://github.com/Heey-Global/verity/issues/2389)) ([1b031f2](https://github.com/Heey-Global/verity/commit/1b031f27a908680fdb351a67c4a6bd0124df0e7f))
* **meetings:** retain connector and calendar startup diagnostics ([#2390](https://github.com/Heey-Global/verity/issues/2390)) ([ce57d23](https://github.com/Heey-Global/verity/commit/ce57d236e466904b9fd25ccd619eda32db50223b))
* **mobile:** unify Home replies and recover stale mockup reviews ([#2386](https://github.com/Heey-Global/verity/issues/2386)) ([7f5e330](https://github.com/Heey-Global/verity/commit/7f5e3309ccddcb15ba128ca8a6e273492118e7e1))
* **repositories:** hide archived repositories from pickers ([#2391](https://github.com/Heey-Global/verity/issues/2391)) ([b965bbf](https://github.com/Heey-Global/verity/commit/b965bbfb4986d6e57735ef0c3b5a158220d31d06))
* **sessions:** hide completed pull requests when work resumes ([#2401](https://github.com/Heey-Global/verity/issues/2401)) ([ddc774a](https://github.com/Heey-Global/verity/commit/ddc774adb780dd360d1b5fbd7ed9d4dfe9bdfea7))
* **storage:** prepare missing maintenance images on demand ([#2392](https://github.com/Heey-Global/verity/issues/2392)) ([2b5a012](https://github.com/Heey-Global/verity/commit/2b5a012da2ec17025a302a5946bf67a1171b85f2))

## [4.85.0](https://github.com/Heey-Global/verity/compare/v4.84.3...v4.85.0) (2026-11-07)


### Features

* **egress:** support protected devcontainer builds ([#2384](https://github.com/Heey-Global/verity/issues/2384)) ([6e70fe9](https://github.com/Heey-Global/verity/commit/6e70fe9e1d407406cb076b09a31d36a66d55a114))
* **instructions:** show repository AGENTS.md beside project Instructions ([#2381](https://github.com/Heey-Global/verity/issues/2381)) ([17f7cd6](https://github.com/Heey-Global/verity/commit/17f7cd646124c208d1579f5d6c9ff58324fcc289))
* **mobile:** open the project Wiki on a start page with readable, linked pages ([#2380](https://github.com/Heey-Global/verity/issues/2380)) ([a616825](https://github.com/Heey-Global/verity/commit/a616825d76b8bdc2429ec400da1510bcfc532bd9))
* **mockups:** mark screens and end the review from the chat ([#2379](https://github.com/Heey-Global/verity/issues/2379)) ([8bc4cdf](https://github.com/Heey-Global/verity/commit/8bc4cdf273ee3733b60c81fc7b81425936d6de72))
* **projects:** allow one repository to back several projects ([#2377](https://github.com/Heey-Global/verity/issues/2377)) ([fa79ed1](https://github.com/Heey-Global/verity/commit/fa79ed1f1a3ceb8ed850e4945a6e387b9bf630f3))

## [4.84.3](https://github.com/Heey-Global/verity/compare/v4.84.2...v4.84.3) (2026-11-07)


### Bug Fixes

* **deps:** update dependency @anthropic-ai/claude-code to v2.1.318 ([#2361](https://github.com/Heey-Global/verity/issues/2361)) ([9790c85](https://github.com/Heey-Global/verity/commit/9790c853dac9d6182f57b39ac708e9abab6aec86))
* **deps:** update dependency fast-xml-parser to v5.12.0 ([#2362](https://github.com/Heey-Global/verity/issues/2362)) ([dc3bc2f](https://github.com/Heey-Global/verity/commit/dc3bc2fb2ea107fe12e104c1e98c3cef190f9399))
* **git:** pin brokered forge transport to HTTP/1.1 ([#2370](https://github.com/Heey-Global/verity/issues/2370)) ([4dcc7dc](https://github.com/Heey-Global/verity/commit/4dcc7dc356a64fca02b369590f260ba348a693e5))
* **sessions:** refresh pull request status during active turns ([#2371](https://github.com/Heey-Global/verity/issues/2371)) ([2e08681](https://github.com/Heey-Global/verity/commit/2e086813a957d379fc52485deca20240a3baca5f))
* **storage:** reclaim runner caches with fenced maintenance ([#2365](https://github.com/Heey-Global/verity/issues/2365)) ([4334f53](https://github.com/Heey-Global/verity/commit/4334f53493d6c7cfb71f372c66bc98867dfa3de6))

## [4.84.2](https://github.com/Heey-Global/verity/compare/v4.84.1...v4.84.2) (2026-11-07)


### Bug Fixes

* **egress:** use systemd API bpffs during host provisioning ([#2355](https://github.com/Heey-Global/verity/issues/2355)) ([e85912b](https://github.com/Heey-Global/verity/commit/e85912b18761f185a1a0fa2afcf13c5b19bdfd10))
* **server:** retire completed update helper containers ([#2356](https://github.com/Heey-Global/verity/issues/2356)) ([2dacf19](https://github.com/Heey-Global/verity/commit/2dacf19f2eec50801e25bcae20a77137909dbcb2))


### Performance Improvements

* **ci:** run backup recovery acceptance in its own server-image leg ([#2352](https://github.com/Heey-Global/verity/issues/2352)) ([e982bd8](https://github.com/Heey-Global/verity/commit/e982bd82bb79b2a77d2422a395dc3df507b87442))

## [4.84.1](https://github.com/Heey-Global/verity/compare/v4.84.0...v4.84.1) (2026-11-06)


### Bug Fixes

* **egress:** await Docker relay reload and preserve safe diagnostics ([#2346](https://github.com/Heey-Global/verity/issues/2346)) ([f7953fa](https://github.com/Heey-Global/verity/commit/f7953fafc4ec87033361a084f4c8b6b1b485369d))
* **meetings:** preserve transcripts with pending provider segments ([#2349](https://github.com/Heey-Global/verity/issues/2349)) ([422a084](https://github.com/Heey-Global/verity/commit/422a0843693d86677f78333148618e639f857e8b))
* **mobile:** authenticate EAS signing for native extension targets ([#2348](https://github.com/Heey-Global/verity/issues/2348)) ([258d3d3](https://github.com/Heey-Global/verity/commit/258d3d3e0f92e2316ad705d43d1166ee503c7377))


### Performance Improvements

* **ci:** separate fast changes classification from check resolution ([#2351](https://github.com/Heey-Global/verity/issues/2351)) ([19c4bc7](https://github.com/Heey-Global/verity/commit/19c4bc76091421711c813bd7b4a749c4ccd3b7e1))
* **lint:** reduce documentation parsing in type-aware workers ([#2347](https://github.com/Heey-Global/verity/issues/2347)) ([a2aabac](https://github.com/Heey-Global/verity/commit/a2aabac422121043a99135b249ca6c862de6eb69))

## [4.84.0](https://github.com/Heey-Global/verity/compare/v4.83.0...v4.84.0) (2026-11-06)


### Features

* **assistant:** prepare and join live meetings from the calendar ([#2342](https://github.com/Heey-Global/verity/issues/2342)) ([3455a7a](https://github.com/Heey-Global/verity/commit/3455a7a38b49ed50e77566730f68ede48af0710d))
* **mobile:** compact project page with a Now work list and visible plan approvals ([#2331](https://github.com/Heey-Global/verity/issues/2331)) ([773d4ac](https://github.com/Heey-Global/verity/commit/773d4accfbd498779779f80173c703740e8d0d04))
* **projects:** support multiple repositories and project inquiries ([#2341](https://github.com/Heey-Global/verity/issues/2341)) ([87acac9](https://github.com/Heey-Global/verity/commit/87acac95b1bd2b14537a94bc6edfe6d791d214fa))


### Bug Fixes

* **deps:** override vulnerable glob and minimatch releases ([#2324](https://github.com/Heey-Global/verity/issues/2324)) ([3cb7948](https://github.com/Heey-Global/verity/commit/3cb794819119dccbca993765ac84e5f99f48c4e1))
* **deps:** update dependency @agentclientprotocol/sdk to v2.4.0 ([#2314](https://github.com/Heey-Global/verity/issues/2314)) ([7cbb7b0](https://github.com/Heey-Global/verity/commit/7cbb7b07af15e95b7b86171f53c0420abf7c3730))
* **egress:** repair automatic Staging host assessment ([#2329](https://github.com/Heey-Global/verity/issues/2329)) ([bbd8fe4](https://github.com/Heey-Global/verity/commit/bbd8fe44b3e02457e1c083670e0e643a1357bb1b))
* **meetings:** skip summaries of empty meetings and log the online meeting data path ([#2344](https://github.com/Heey-Global/verity/issues/2344)) ([237654a](https://github.com/Heey-Global/verity/commit/237654ac3ccd271e4f76e00828d4c2b1ad434384))
* **pr:** clarify merge feedback and recover completed repairs ([#2337](https://github.com/Heey-Global/verity/issues/2337)) ([78be57c](https://github.com/Heey-Global/verity/commit/78be57ceb815dcbd3b8c1eb95cd8f751293f8f02))
* **sandbox:** restore guarded Git path and diagnose broker failures ([#2336](https://github.com/Heey-Global/verity/issues/2336)) ([d5e1848](https://github.com/Heey-Global/verity/commit/d5e18486b6fe126e4821bcc528c3fd9aa2904b75))
* **security:** start vulnerability fixes directly and track progress ([#2330](https://github.com/Heey-Global/verity/issues/2330)) ([a596951](https://github.com/Heey-Global/verity/commit/a5969517ce292b5c5b9696db87664e984ef7764d))

## [4.83.0](https://github.com/Heey-Global/verity/compare/v4.82.0...v4.83.0) (2026-11-06)


### Features

* **assistant:** talk to Verity from the V button and the Apple Watch ([#2298](https://github.com/Heey-Global/verity/issues/2298)) ([a14095a](https://github.com/Heey-Global/verity/commit/a14095a7da1515c92bbefaabaa6d0c9c3e51b363))


### Bug Fixes

* **deps:** update dependency @fastify/rate-limit to v11.2.2 ([#2309](https://github.com/Heey-Global/verity/issues/2309)) ([b3307d8](https://github.com/Heey-Global/verity/commit/b3307d8971fd979fdd61f498c6f4735f762b2016))
* **deps:** update dependency fastify to v5.12.8 ([#2310](https://github.com/Heey-Global/verity/issues/2310)) ([a6aa794](https://github.com/Heey-Global/verity/commit/a6aa794a5920c1b6767a3d80d52ba1358b14119c))
* **deps:** update dependency minimatch to v11.0.4 ([#2311](https://github.com/Heey-Global/verity/issues/2311)) ([913e491](https://github.com/Heey-Global/verity/commit/913e491dc184b8be274623d5aaf8ec4bd3bf7ffb))
* **preview:** enforce strict PIN budget responses and escalating IP pauses ([#2299](https://github.com/Heey-Global/verity/issues/2299)) ([00d3ac6](https://github.com/Heey-Global/verity/commit/00d3ac6715292190914a36f8c05e56de81948ac9))

## [4.82.0](https://github.com/Heey-Global/verity/compare/v4.81.0...v4.82.0) (2026-11-05)


### Features

* add Verity's page for cross-project knowledge ([#2289](https://github.com/Heey-Global/verity/issues/2289)) ([4c8d848](https://github.com/Heey-Global/verity/commit/4c8d84820e50a43c1c5b4f213efd28aca3331d16))
* **mockups:** add design review rounds before implementation ([#2295](https://github.com/Heey-Global/verity/issues/2295)) ([b77eae1](https://github.com/Heey-Global/verity/commit/b77eae10c57c6cb1564e01e030ae7a917fa3e398))


### Bug Fixes

* **gmail:** download attachments directly to workspace files ([#2294](https://github.com/Heey-Global/verity/issues/2294)) ([c02f2a7](https://github.com/Heey-Global/verity/commit/c02f2a76225ee562aa2fc36f680f385b956772b5))

## [4.81.0](https://github.com/Heey-Global/verity/compare/v4.80.2...v4.81.0) (2026-11-05)


### Features

* **mobile:** add a project page to the new design preview ([#2277](https://github.com/Heey-Global/verity/issues/2277)) ([2e28b54](https://github.com/Heey-Global/verity/commit/2e28b547bae3874f85e995877a4da9d8dcdbf106))
* **planning:** structured specs and mockups from real app components ([#2279](https://github.com/Heey-Global/verity/issues/2279)) ([1485be0](https://github.com/Heey-Global/verity/commit/1485be00bf71aa08a0d5fbb0293ab606a4f1089b))
* **server:** let members keep their own view state ([#2287](https://github.com/Heey-Global/verity/issues/2287)) ([441de85](https://github.com/Heey-Global/verity/commit/441de857b478cbee635e20052669d1a77bc2a0b1))


### Bug Fixes

* **mobile:** offer newer server releases after host update failure ([#2286](https://github.com/Heey-Global/verity/issues/2286)) ([d99be22](https://github.com/Heey-Global/verity/commit/d99be22a78f48d08f993eac01cfdbc89814eb150))
* **sandbox:** reuse compatible local npm installations ([#2280](https://github.com/Heey-Global/verity/issues/2280)) ([8644fb9](https://github.com/Heey-Global/verity/commit/8644fb99f753908463cad9ea7704b5e51f3c20f8))

## [4.80.2](https://github.com/Heey-Global/verity/compare/v4.80.1...v4.80.2) (2026-11-05)


### Bug Fixes

* **self-update:** provision egress through the direct systemd manager ([#2278](https://github.com/Heey-Global/verity/issues/2278)) ([b305218](https://github.com/Heey-Global/verity/commit/b3052186fd3cdcb8c0dd062ae6fc7b1bd54fc8f1))
* **self-update:** separate upgrade and rollback smoke fixtures ([#2275](https://github.com/Heey-Global/verity/issues/2275)) ([01a782f](https://github.com/Heey-Global/verity/commit/01a782f2805193bf2380fd37ee1a7d70a29d6181))

## [4.80.1](https://github.com/Heey-Global/verity/compare/v4.80.0...v4.80.1) (2026-11-05)


### Bug Fixes

* **deps:** update dependency kysely to v0.29.8 ([#2268](https://github.com/Heey-Global/verity/issues/2268)) ([b196c30](https://github.com/Heey-Global/verity/commit/b196c302767d52e1339a5b21360c860ed1963e28))
* **deps:** update dependency pdfjs-dist to v6.5.438 ([#2269](https://github.com/Heey-Global/verity/issues/2269)) ([a4de1d3](https://github.com/Heey-Global/verity/commit/a4de1d30ff783d6ca545e139983e6123014fe7b8))
* **egress:** enable signed staging assessment and harden provisioning ([#2258](https://github.com/Heey-Global/verity/issues/2258)) ([8414db2](https://github.com/Heey-Global/verity/commit/8414db2c3247a1e201146f13a2c59a14cb255846))
* **egress:** expose retrofit status and recover interrupted renewal ([#2253](https://github.com/Heey-Global/verity/issues/2253)) ([a0c904e](https://github.com/Heey-Global/verity/commit/a0c904eb4aa073c04ab9d37bb6f7caf1246eedc6))
* **installer:** clean pairing leftovers and tolerate vanished containers ([#2260](https://github.com/Heey-Global/verity/issues/2260)) ([d6114aa](https://github.com/Heey-Global/verity/commit/d6114aa2ac51179fd5d4afb7d257ca81ae3dc24d))
* **knowledge:** clarify unavailable Wiki errors ([#2264](https://github.com/Heey-Global/verity/issues/2264)) ([cd4fdff](https://github.com/Heey-Global/verity/commit/cd4fdffe559809f7b56ef92677bbb854ecfe8aed))
* **meetings:** name the failed Uplink step when an online meeting cannot start ([#2261](https://github.com/Heey-Global/verity/issues/2261)) ([66c8a48](https://github.com/Heey-Global/verity/commit/66c8a480c8a607317904c55aba1c526c027b0d3f))
* **preview:** preserve online shares during update key handover ([#2256](https://github.com/Heey-Global/verity/issues/2256)) ([cf5026d](https://github.com/Heey-Global/verity/commit/cf5026d2db3757569b5ee346a3f1e68f60eefed6))
* **self-update:** retire leftover Servers, retain logs and tolerate seed cleanup churn ([#2265](https://github.com/Heey-Global/verity/issues/2265)) ([9661dde](https://github.com/Heey-Global/verity/commit/9661ddefcef789f29f6aa65b78ace837473bcd88))
* **server:** back off PR polling without CI and scan local projects ([#2263](https://github.com/Heey-Global/verity/issues/2263)) ([7d6ceed](https://github.com/Heey-Global/verity/commit/7d6ceed1ee1b74a82a795c95770f1cfc4baeb240))
* **server:** bound session deletion and preserve safe deferred cleanup ([#2267](https://github.com/Heey-Global/verity/issues/2267)) ([ab75186](https://github.com/Heey-Global/verity/commit/ab751868fe5f5e9be72af8a12b4f0294db05d3a1))
* **storage:** expose bounded runner cache failure diagnostics ([#2257](https://github.com/Heey-Global/verity/issues/2257)) ([f6e89c3](https://github.com/Heey-Global/verity/commit/f6e89c3228860ce1b61832cdab36a2b91c35f957))

## [4.80.0](https://github.com/Heey-Global/verity/compare/v4.79.0...v4.80.0) (2026-11-04)


### Features

* **meetings:** redesign meeting flow and allow discarding finished meetings ([#2247](https://github.com/Heey-Global/verity/issues/2247)) ([2720f51](https://github.com/Heey-Global/verity/commit/2720f512bf1fcc994934c7e18959e62ad6565bc7))


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/codex-acp to v2.5.0 ([#2235](https://github.com/Heey-Global/verity/issues/2235)) ([b4f075a](https://github.com/Heey-Global/verity/commit/b4f075a5764325d2d73a5dc1a8e8d08f9cacdb27))

## [4.79.0](https://github.com/Heey-Global/verity/compare/v4.78.0...v4.79.0) (2026-11-04)


### Features

* **egress:** provision managed control paths and explain readiness ([#2239](https://github.com/Heey-Global/verity/issues/2239)) ([6d23c17](https://github.com/Heey-Global/verity/commit/6d23c1700311f532943f9dad58b9bcaabda8d5d2))
* per-person overview state and dismissible Home items ([#2238](https://github.com/Heey-Global/verity/issues/2238)) ([4dd3914](https://github.com/Heey-Global/verity/commit/4dd391455ed50e86d8454b9db174917a01525999))


### Bug Fixes

* **knowledge:** simplify Wiki navigation and sync notices ([#2242](https://github.com/Heey-Global/verity/issues/2242)) ([c7efb3f](https://github.com/Heey-Global/verity/commit/c7efb3fc2c8f5069f9cfc4639a75e7209af714b1))
* **server:** reduce redundant runner and preview work ([#2243](https://github.com/Heey-Global/verity/issues/2243)) ([bfe65a9](https://github.com/Heey-Global/verity/commit/bfe65a92d80e52dd2596f55b36fabca559323a0c))

## [4.78.0](https://github.com/Heey-Global/verity/compare/v4.77.1...v4.78.0) (2026-11-04)


### Features

* **egress:** add destination controls and constrained package paths ([#2227](https://github.com/Heey-Global/verity/issues/2227)) ([96e6bee](https://github.com/Heey-Global/verity/commit/96e6bee6b2baaefd5b38208f4df1c529fbebc524))
* **mobile:** add Home as an inbox behind a preview switch ([#2222](https://github.com/Heey-Global/verity/issues/2222)) ([eacc872](https://github.com/Heey-Global/verity/commit/eacc872449fa1604ee754e32d77f3997e253b0af))


### Bug Fixes

* **deps:** update dependency @fastify/websocket to v11.3.6 ([#2233](https://github.com/Heey-Global/verity/issues/2233)) ([0572f13](https://github.com/Heey-Global/verity/commit/0572f1332ac36601d805da7ff9bf38e8478691a7))
* **deps:** update dependency ws to v8.22.1 ([#2234](https://github.com/Heey-Global/verity/issues/2234)) ([9155441](https://github.com/Heey-Global/verity/commit/9155441041ea49f93552c331ddda59ec7346c4a5))
* **mcp:** expose transport progress before upstream headers ([#2223](https://github.com/Heey-Global/verity/issues/2223)) ([31d9173](https://github.com/Heey-Global/verity/commit/31d9173f2a85a88d2deade5849d3be6ea966bf9e))
* **server:** use Unix timestamps for Docker log windows ([#2229](https://github.com/Heey-Global/verity/issues/2229)) ([d32cf5a](https://github.com/Heey-Global/verity/commit/d32cf5a0bf00ee02ea0347cdee44d4fcaafaad68))
* **storage:** share project npm caches and reclaim idle cache data ([#2226](https://github.com/Heey-Global/verity/issues/2226)) ([e8d978a](https://github.com/Heey-Global/verity/commit/e8d978ad9bb317d19fb64faf41681f12db49daed))


### Performance Improvements

* reduce lint metadata work and preserve egress lease continuity ([#2228](https://github.com/Heey-Global/verity/issues/2228)) ([9a7c559](https://github.com/Heey-Global/verity/commit/9a7c559cda5bb9081e3ea4bc6f8557093dbf03d1))

## [4.77.1](https://github.com/Heey-Global/verity/compare/v4.77.0...v4.77.1) (2026-11-03)


### Bug Fixes

* **mcp:** distinguish upstream timeouts and log failure stages ([#2218](https://github.com/Heey-Global/verity/issues/2218)) ([b7a58ab](https://github.com/Heey-Global/verity/commit/b7a58ab27e614580213c0c8d4b1427bb7a971985))

## [4.77.0](https://github.com/Heey-Global/verity/compare/v4.76.0...v4.77.0) (2026-11-03)


### Features

* **agent:** add scoped context and trusted capabilities ([#2212](https://github.com/Heey-Global/verity/issues/2212)) ([5f5ada5](https://github.com/Heey-Global/verity/commit/5f5ada50b097ab2b3d73413a1d70b54377c62dab))
* **knowledge:** add direct project browsing and protect Wiki writes ([#2215](https://github.com/Heey-Global/verity/issues/2215)) ([b9c6a74](https://github.com/Heey-Global/verity/commit/b9c6a74e540b4e94a06b34b6115507eaa56acf5b))


### Bug Fixes

* **meetings:** restore calendar selection and reliable web startup ([#2205](https://github.com/Heey-Global/verity/issues/2205)) ([4dac91e](https://github.com/Heey-Global/verity/commit/4dac91e1bf9cd97d8114938add501b7b1e6fb61d))
* **mobile:** expose native pre-data read transitions ([#2206](https://github.com/Heey-Global/verity/issues/2206)) ([1a5b444](https://github.com/Heey-Global/verity/commit/1a5b44470ed0e49dec08f69a7b1bbc1586aa52f8))
* **projects:** restore local code workspaces and GitHub disconnect ([#2211](https://github.com/Heey-Global/verity/issues/2211)) ([9acc428](https://github.com/Heey-Global/verity/commit/9acc42872d8f1097cd83a9ecffdeee944e1a3867))
* **session:** decouple deletion from runner cleanup ([#2207](https://github.com/Heey-Global/verity/issues/2207)) ([19f281e](https://github.com/Heey-Global/verity/commit/19f281e3b51bbd3642c7d26bc8897b57a72dfacd))


### Performance Improvements

* **server:** reduce polling-driven Docker execs ([#2208](https://github.com/Heey-Global/verity/issues/2208)) ([7e200b1](https://github.com/Heey-Global/verity/commit/7e200b12402c1f4c065e8334c45091607bf4b186))

## [4.76.0](https://github.com/Heey-Global/verity/compare/v4.75.0...v4.76.0) (2026-11-03)


### Features

* **egress:** wire global network protection into server starts ([#2192](https://github.com/Heey-Global/verity/issues/2192)) ([6e7c5e2](https://github.com/Heey-Global/verity/commit/6e7c5e222dcb9d12774fd8375cf33977c2510cd9))


### Bug Fixes

* **deps:** update Claude Code and OpenCode ([#2199](https://github.com/Heey-Global/verity/issues/2199)) ([17c7d11](https://github.com/Heey-Global/verity/commit/17c7d114fd64416874e411f64ad2d5795fea8c27))
* **deps:** update dependency @agentclientprotocol/sdk to v2.2.0 ([#2200](https://github.com/Heey-Global/verity/issues/2200)) ([2747c6e](https://github.com/Heey-Global/verity/commit/2747c6eddd3c984a235159c9059474a73cc3db42))
* **deps:** update dependency @napi-rs/canvas to v1.1.0 ([#2201](https://github.com/Heey-Global/verity/issues/2201)) ([c057d29](https://github.com/Heey-Global/verity/commit/c057d29216aaf3a3de0600630d0df15780a204f1))
* **diagnostics:** classify invalid recording responses safely ([#2194](https://github.com/Heey-Global/verity/issues/2194)) ([988286e](https://github.com/Heey-Global/verity/commit/988286ed0080ae91fbd5a05137eb848e66b1de2e))
* **push:** contain repeated failed Expo deliveries ([#2191](https://github.com/Heey-Global/verity/issues/2191)) ([e9c1e63](https://github.com/Heey-Global/verity/commit/e9c1e63c14e40c32d850ad36e5bd477c03b56e9f))
* **self-update:** preserve runtime renewal and reboot recovery ([#2195](https://github.com/Heey-Global/verity/issues/2195)) ([73f240c](https://github.com/Heey-Global/verity/commit/73f240c2969fb13866d0beed81a9677ce76a0c8e))
* **server:** bound push retries, protect Repair and batch session reads ([#2196](https://github.com/Heey-Global/verity/issues/2196)) ([94f3ae1](https://github.com/Heey-Global/verity/commit/94f3ae145ab96fd1bd35f2d4d9e6522df233bdc2))

## [4.75.0](https://github.com/Heey-Global/verity/compare/v4.74.0...v4.75.0) (2026-11-02)


### Features

* **egress:** admit OpenCode's Exa search endpoint as a fenced system target ([#2186](https://github.com/Heey-Global/verity/issues/2186)) ([22d34c1](https://github.com/Heey-Global/verity/commit/22d34c185f1bdde9ca6059021e47e40f53f0146d))
* **egress:** answer sandbox DNS only with host-admitted direct names ([#2184](https://github.com/Heey-Global/verity/issues/2184)) ([0d73862](https://github.com/Heey-Global/verity/commit/0d738627d6170d19d527e36dee2a4502d72a34f1))
* **egress:** keep broker and system destinations out of direct grants ([#2181](https://github.com/Heey-Global/verity/issues/2181)) ([eac6eaa](https://github.com/Heey-Global/verity/commit/eac6eaa406ea2fda0452fd5eab09340c0b7fcc54))
* **egress:** route Git and gh through the Forge broker under the project fence ([#2182](https://github.com/Heey-Global/verity/issues/2182)) ([4c37c2b](https://github.com/Heey-Global/verity/commit/4c37c2b43b432e794e24b13779668ce5078e919b))
* **meetings:** join online meetings from watched Google calendars ([#2167](https://github.com/Heey-Global/verity/issues/2167)) ([b0cd9fe](https://github.com/Heey-Global/verity/commit/b0cd9fec970bb1df48cc405a92e79d188b09af1b))


### Bug Fixes

* **deps:** update agent clis ([#2172](https://github.com/Heey-Global/verity/issues/2172)) ([55d5886](https://github.com/Heey-Global/verity/commit/55d5886f21a777bb8ef36b4eb7008e9d33b31010))
* **meetings:** show ongoing recordings on other devices ([#2185](https://github.com/Heey-Global/verity/issues/2185)) ([2b7eb75](https://github.com/Heey-Global/verity/commit/2b7eb754d031bc1f0bbe3b4ff50636a0c33e1dd1))

## [4.74.0](https://github.com/Heey-Global/verity/compare/v4.73.0...v4.74.0) (2026-11-02)


### Features

* **knowledge:** remember confirmed project decisions across chats ([#2165](https://github.com/Heey-Global/verity/issues/2165)) ([6b8cc1d](https://github.com/Heey-Global/verity/commit/6b8cc1d16877949f4d957d147e4025f0e5227764))
* **qa:** delegate and supervise project assignments ([#2171](https://github.com/Heey-Global/verity/issues/2171)) ([cb7d6d8](https://github.com/Heey-Global/verity/commit/cb7d6d8f310a2b6a89763968ce40d69b51ef89d2))


### Bug Fixes

* **build-storage:** reclaim orphaned builder admission leases ([#2180](https://github.com/Heey-Global/verity/issues/2180)) ([3464033](https://github.com/Heey-Global/verity/commit/34640330d0370a6da56b5932c8f77ebc610035c9))
* **ci:** restore session repairs and analyze recurring failures ([#2168](https://github.com/Heey-Global/verity/issues/2168)) ([0a167fa](https://github.com/Heey-Global/verity/commit/0a167fab989fd33724799c7fd279740ff4ae3385))
* **installer:** apply server GID without requiring a named host group ([#2179](https://github.com/Heey-Global/verity/issues/2179)) ([03c27cb](https://github.com/Heey-Global/verity/commit/03c27cb39229de7a71ac60058f1e84e2878227cc))
* **mobile:** retain repaired OTA tooling across source checkout ([#2164](https://github.com/Heey-Global/verity/issues/2164)) ([ef3133b](https://github.com/Heey-Global/verity/commit/ef3133be9209712390eb2f4d3131188517cdbf6c))

## [4.73.0](https://github.com/Heey-Global/verity/compare/v4.72.0...v4.73.0) (2026-11-01)


### Features

* **mcp:** discover OAuth and complete native/web sign-ins ([#2160](https://github.com/Heey-Global/verity/issues/2160)) ([d23b893](https://github.com/Heey-Global/verity/commit/d23b893d390210052c61477f08efb84c982c65b2))
* **self-update:** renew host runtime services independently of builder admission ([#2159](https://github.com/Heey-Global/verity/issues/2159)) ([6ff2410](https://github.com/Heey-Global/verity/commit/6ff2410d2b159a4134fb115202c2c9e7583ffa27))


### Bug Fixes

* **egress:** refresh sandbox gateway neighbor after admission ([#2161](https://github.com/Heey-Global/verity/issues/2161)) ([d8dfcbd](https://github.com/Heey-Global/verity/commit/d8dfcbd8e70c6c38b93fdfc4f7ec011ea8bf0fc2))
* **mobile:** parse multipart OTA manifest responses ([#2155](https://github.com/Heey-Global/verity/issues/2155)) ([04199d6](https://github.com/Heey-Global/verity/commit/04199d682dc442b160634d95dcd6abc16fc6a403))


### Performance Improvements

* **egress:** batch fresh host renewal inspections ([#2135](https://github.com/Heey-Global/verity/issues/2135)) ([f673769](https://github.com/Heey-Global/verity/commit/f67376935851b6f3a7737e1ae34fe61d92899126))

## [4.72.0](https://github.com/Heey-Global/verity/compare/v4.71.1...v4.72.0) (2026-11-01)


### Features

* **sandbox:** add elastic memory limits and resilient OOM handling ([#2142](https://github.com/Heey-Global/verity/issues/2142)) ([923158f](https://github.com/Heey-Global/verity/commit/923158f56f4481aef0055a5a7fe506cd4adee739))


### Bug Fixes

* **diagnostics:** preserve safe stop and export failure reasons ([#2147](https://github.com/Heey-Global/verity/issues/2147)) ([daa9c27](https://github.com/Heey-Global/verity/commit/daa9c27788d24312dd07541056874ec4624d741b))
* **self-update:** keep builder detail out of host runtime error ([#2154](https://github.com/Heey-Global/verity/issues/2154)) ([718a93d](https://github.com/Heey-Global/verity/commit/718a93ddcbabb2a327830bc6d60e1f1429f5b720))

## [4.71.1](https://github.com/Heey-Global/verity/compare/v4.71.0...v4.71.1) (2026-11-01)


### Bug Fixes

* **deploy:** move gVisor to release-20261026.0 ([#2148](https://github.com/Heey-Global/verity/issues/2148)) ([0ae1771](https://github.com/Heey-Global/verity/commit/0ae17715ca0b1ac4e82bead9c3f35a27e35b4ebf))

## [4.71.0](https://github.com/Heey-Global/verity/compare/v4.70.0...v4.71.0) (2026-11-01)


### Features

* **egress:** compose host lifecycle and direct network admission ([#2117](https://github.com/Heey-Global/verity/issues/2117)) ([aa0cfb8](https://github.com/Heey-Global/verity/commit/aa0cfb8c7947791588834aa5301ffabe8f1d7756))
* **qa:** support one-time PR repair handoffs ([#2136](https://github.com/Heey-Global/verity/issues/2136)) ([899afe3](https://github.com/Heey-Global/verity/commit/899afe3e82fd7a9215952b861de068c5f263cc06))
* **self-update:** install archive-only gVisor releases through the update path ([#2140](https://github.com/Heey-Global/verity/issues/2140)) ([cb981b0](https://github.com/Heey-Global/verity/commit/cb981b014341a07ab3e57128f8f79621e056da79))


### Bug Fixes

* **deps:** update agent clis ([#2130](https://github.com/Heey-Global/verity/issues/2130)) ([c0c6937](https://github.com/Heey-Global/verity/commit/c0c69379a4a6a997f5c4d38393e1931fa493c59c))
* **deps:** update dependency @agentclientprotocol/sdk to v2.1.0 ([#2131](https://github.com/Heey-Global/verity/issues/2131)) ([80043be](https://github.com/Heey-Global/verity/commit/80043bee6f1964ac92e221ce61e9d7dca1c9bcd0))
* **deps:** update dependency @devcontainers/cli to v0.90.0 ([#2132](https://github.com/Heey-Global/verity/issues/2132)) ([5db0902](https://github.com/Heey-Global/verity/commit/5db0902a52bb14db8b996b475d8eea0bcc56b4d7))
* **deps:** update dependency minimatch to v11.0.3 ([#2128](https://github.com/Heey-Global/verity/issues/2128)) ([d45c9d8](https://github.com/Heey-Global/verity/commit/d45c9d820988f229643187ddab205eae9bb38b88))
* **egress:** preserve routed admission and crash recovery ([#2122](https://github.com/Heey-Global/verity/issues/2122)) ([60e368e](https://github.com/Heey-Global/verity/commit/60e368e5feb6be426dd9b21c9635ef3add9565a0))
* **mobile:** recover device unlock after a failed Face ID read ([#2123](https://github.com/Heey-Global/verity/issues/2123)) ([7de2492](https://github.com/Heey-Global/verity/commit/7de249235af63fcb4560c2ecf026170f9b5c34d4))
* **mobile:** request JSON for OTA manifest validation ([#2141](https://github.com/Heey-Global/verity/issues/2141)) ([cafeec6](https://github.com/Heey-Global/verity/commit/cafeec607b184325a66ce2671c4112a3c438043e))
* **storage:** preserve idle retention across scans and wait for mutations ([#2120](https://github.com/Heey-Global/verity/issues/2120)) ([dce79e1](https://github.com/Heey-Global/verity/commit/dce79e1b0af2f9a7fc18741a8ab1fc3fc17dadd8))


### Performance Improvements

* **lint:** cache classifications and automate push preparation ([#2125](https://github.com/Heey-Global/verity/issues/2125)) ([c89aa25](https://github.com/Heey-Global/verity/commit/c89aa25420c18ced8c2f05180a761b03947b3b5f))

## [4.70.0](https://github.com/Heey-Global/verity/compare/v4.69.0...v4.70.0) (2026-10-31)


### Features

* **assistant:** show open scheduling requests of granted projects ([#2112](https://github.com/Heey-Global/verity/issues/2112)) ([32f0f90](https://github.com/Heey-Global/verity/commit/32f0f9035e756ee072ee71d4121aed050597533f))
* **egress:** bind admission to current policy and sponsor ([#2108](https://github.com/Heey-Global/verity/issues/2108)) ([a25683c](https://github.com/Heey-Global/verity/commit/a25683ce4cebe039557e31d15356b20b50a1a1d2))
* **qa:** add bounded CI and release analysis ([#2111](https://github.com/Heey-Global/verity/issues/2111)) ([702760b](https://github.com/Heey-Global/verity/commit/702760bba7c640d680422c37d60753eb6bbd837e))


### Bug Fixes

* **server:** drain scheduling work before shutdown ([#2109](https://github.com/Heey-Global/verity/issues/2109)) ([7666b70](https://github.com/Heey-Global/verity/commit/7666b7058b1ea25a373dfb46899f1507f047bb8c))

## [4.69.0](https://github.com/Heey-Global/verity/compare/v4.68.0...v4.69.0) (2026-10-31)


### Features

* **egress:** bound host DNS answers and destination leases ([#2107](https://github.com/Heey-Global/verity/issues/2107)) ([bc6b703](https://github.com/Heey-Global/verity/commit/bc6b70385527234fcadf3bdac990c75651595387))
* **egress:** enforce immutable host packet deadlines ([#2081](https://github.com/Heey-Global/verity/issues/2081)) ([752d53a](https://github.com/Heey-Global/verity/commit/752d53a11a7269a20cb68894cdd733e350ff6596))
* **mobile:** enable CPU recording in regular OTA staging ([#2098](https://github.com/Heey-Global/verity/issues/2098)) ([f7e41dc](https://github.com/Heey-Global/verity/commit/f7e41dc77015ff0a5e5e95fd89fbde52f21d97a1))
* **scheduling:** guide meeting requests and edit them on the approval card ([#2097](https://github.com/Heey-Global/verity/issues/2097)) ([cb1c086](https://github.com/Heey-Global/verity/commit/cb1c086532208315bab592cf504098875dbd818a))
* **storage:** reclaim idle dependencies and native BuildKit state on demand ([#2094](https://github.com/Heey-Global/verity/issues/2094)) ([fc5a829](https://github.com/Heey-Global/verity/commit/fc5a8293c248a184cf1d6e2cd0320ad7283a2126))


### Bug Fixes

* **deps:** update agent clis ([#2101](https://github.com/Heey-Global/verity/issues/2101)) ([3bf7784](https://github.com/Heey-Global/verity/commit/3bf77841d552c8d2d49125206776594e744c047e))
* **deps:** update dependency @fastify/compress to v9.3.0 ([#2102](https://github.com/Heey-Global/verity/issues/2102)) ([15b59c1](https://github.com/Heey-Global/verity/commit/15b59c14977d69e9d5cb77f2932c0fe7f3078b37))
* **deps:** update dependency @modelcontextprotocol/ext-apps to v2.0.4 ([#2100](https://github.com/Heey-Global/verity/issues/2100)) ([e7aeb2d](https://github.com/Heey-Global/verity/commit/e7aeb2d4cb6ef915a84a740d1227a8efe0bdf1dc))
* **deps:** update dependency minimatch to v11 ([#2103](https://github.com/Heey-Global/verity/issues/2103)) ([5d5adef](https://github.com/Heey-Global/verity/commit/5d5adefc3fbeded890bf7fd32435d731e258fb32))
* **github:** isolate discovery failures from PR status reads ([#2095](https://github.com/Heey-Global/verity/issues/2095)) ([56a4652](https://github.com/Heey-Global/verity/commit/56a4652207fb3189b75e813ace34280440eee24e))
* **lint:** bound memory and reuse dependency-aware results ([#2084](https://github.com/Heey-Global/verity/issues/2084)) ([293839c](https://github.com/Heey-Global/verity/commit/293839c5f6c73fda508e8207c45aa132eb9bf748))
* **release:** compare plain tar toolkit Feature archives ([#2089](https://github.com/Heey-Global/verity/issues/2089)) ([8fe0604](https://github.com/Heey-Global/verity/commit/8fe06040fc81b66e23666d1cf22e0173333796a0))
* **release:** reuse equivalent toolkit payloads on retry ([#2088](https://github.com/Heey-Global/verity/issues/2088)) ([112ddb8](https://github.com/Heey-Global/verity/commit/112ddb87c5e85af77e1c2adf2c864359ebbce0e9))
* **release:** support corrected source recovery without candidate collisions ([#2085](https://github.com/Heey-Global/verity/issues/2085)) ([92b46fb](https://github.com/Heey-Global/verity/commit/92b46fb2984557eb2ca2a1a851ad723836864e22))
* **updater:** connect backup provisioning to host systemd ([#2104](https://github.com/Heey-Global/verity/issues/2104)) ([03f0732](https://github.com/Heey-Global/verity/commit/03f0732f54c847e32494b1e9173a7a1ce0518680))
* **updater:** resume standby failures and explain retry outcomes ([#2093](https://github.com/Heey-Global/verity/issues/2093)) ([257dde1](https://github.com/Heey-Global/verity/commit/257dde1e1d51c52bc90880b603ed187b377d488f))

## [4.68.0](https://github.com/Heey-Global/verity/compare/v4.67.0...v4.68.0) (2026-10-30)


### Features

* **egress:** enforce systemd boot and recovery readiness ([#2067](https://github.com/Heey-Global/verity/issues/2067)) ([18b8c76](https://github.com/Heey-Global/verity/commit/18b8c765c3648647d1abc1bfb55af7135f5ef9d8))
* **mobile:** add bounded CPU captures to staging diagnostic builds ([#2061](https://github.com/Heey-Global/verity/issues/2061)) ([87ccde9](https://github.com/Heey-Global/verity/commit/87ccde948a0890ee2b49507f87174ba9cab7765d))
* **mobile:** distribute staging CPU profiling builds ([#2072](https://github.com/Heey-Global/verity/issues/2072)) ([e351edb](https://github.com/Heey-Global/verity/commit/e351edb18126d861d7239d14c9c272102d25930d))


### Bug Fixes

* **backup:** provision backup prerequisites through normal updates ([#2060](https://github.com/Heey-Global/verity/issues/2060)) ([212bd5b](https://github.com/Heey-Global/verity/commit/212bd5bcb93a4a86d886cc8e9104686f0d9c2dc6))
* **deps:** update agent CLIs with ACP compatibility fixes ([#2074](https://github.com/Heey-Global/verity/issues/2074)) ([66514d3](https://github.com/Heey-Global/verity/commit/66514d340c3c3d4418ba5c217ae0c2f5eeae5948))
* **egress:** preserve retained sandboxes through Server and Docker recovery ([#2076](https://github.com/Heey-Global/verity/issues/2076)) ([1b09d9f](https://github.com/Heey-Global/verity/commit/1b09d9f89466a91def310ad5ae433d89003c1cc9))
* **storage:** reclaim disposable session and deployment resources ([#2075](https://github.com/Heey-Global/verity/issues/2075)) ([d2723ce](https://github.com/Heey-Global/verity/commit/d2723ced05fe95844fbbfc9b4cfa5bc2c756b8a5))

## [4.67.0](https://github.com/Heey-Global/verity/compare/v4.66.0...v4.67.0) (2026-10-29)


### Features

* **backup:** add mobile setup and enable provisioned backups ([#2053](https://github.com/Heey-Global/verity/issues/2053)) ([df75b9a](https://github.com/Heey-Global/verity/commit/df75b9aa2a18bc118c5d2429183618db3cbd2a99))


### Bug Fixes

* **sessions:** serialize consecutive deletions and bound lint memory ([#2056](https://github.com/Heey-Global/verity/issues/2056)) ([0add0d1](https://github.com/Heey-Global/verity/commit/0add0d19e627d79b9eb2f91ebba0a13990b724aa))

## [4.66.0](https://github.com/Heey-Global/verity/compare/v4.65.0...v4.66.0) (2026-10-29)


### Features

* **assistant:** add the Verity assistant as a Verity Control function ([#2048](https://github.com/Heey-Global/verity/issues/2048)) ([2a1fd31](https://github.com/Heey-Global/verity/commit/2a1fd319d3e0bd3db35a8ac4eb1a93708d878a7b))
* **backup:** harden restore trust and rotate recovery identities ([#2032](https://github.com/Heey-Global/verity/issues/2032)) ([6dce8eb](https://github.com/Heey-Global/verity/commit/6dce8ebfae3c19f79423b794eb615384a351dfd9))
* **egress:** add deny-only host controller and durable start gate ([#2041](https://github.com/Heey-Global/verity/issues/2041)) ([fbed2eb](https://github.com/Heey-Global/verity/commit/fbed2eb345d18e6c184bac96cd71098d3cbd6086))
* **egress:** add host-owned generation-bound network fence ([#2036](https://github.com/Heey-Global/verity/issues/2036)) ([e332fdc](https://github.com/Heey-Global/verity/commit/e332fdc87c1c2144ff2539dd47d005d1cc0787f7))
* **egress:** connect generation lifecycle to deny-only host control ([#2042](https://github.com/Heey-Global/verity/issues/2042)) ([5664536](https://github.com/Heey-Global/verity/commit/56645363c9cdc0f913dcfec6d7b483ea70c013c0))
* **egress:** isolate relay sockets and exercise real Runner topology ([#2046](https://github.com/Heey-Global/verity/issues/2046)) ([c443554](https://github.com/Heey-Global/verity/commit/c4435540c217b3ea4ff20111bb874d83db11e2e4))
* **logs:** list individual audit and system events ([#2052](https://github.com/Heey-Global/verity/issues/2052)) ([be666a4](https://github.com/Heey-Global/verity/commit/be666a482aaf6420c1dc9e57a82d30a0217af25e))
* **qa:** add opt-in CI supervision and repair coordination ([#2040](https://github.com/Heey-Global/verity/issues/2040)) ([0ccdfbf](https://github.com/Heey-Global/verity/commit/0ccdfbf17a7723aef3936fc4c0ee4d1fd6859447))


### Bug Fixes

* **backup:** reject unsafe relocation and extend backend acceptance ([#2039](https://github.com/Heey-Global/verity/issues/2039)) ([179f1f7](https://github.com/Heey-Global/verity/commit/179f1f7c32c3573486ba2ee4a16387c4ede12a46))
* **qa:** recover dispatches and reconcile repair lifecycles ([#2044](https://github.com/Heey-Global/verity/issues/2044)) ([268638c](https://github.com/Heey-Global/verity/commit/268638c8b71d9b1ca11bb92d166f19975c205bbf))
* **qa:** safely admit work after settled marker cleanup ([#2047](https://github.com/Heey-Global/verity/issues/2047)) ([abce14f](https://github.com/Heey-Global/verity/commit/abce14fe4d00a90818d448af7c9463edce80a29e))
* **release:** recover OTA source association after history rewrites ([#2043](https://github.com/Heey-Global/verity/issues/2043)) ([93db44e](https://github.com/Heey-Global/verity/commit/93db44efb5c7d3670b10f6c94ab4f49ead5d5aad))

## [4.65.0](https://github.com/Heey-Global/verity/compare/v4.64.0...v4.65.0) (2026-10-29)


### Features

* **egress:** add draft project policy management ([#2033](https://github.com/Heey-Global/verity/issues/2033)) ([6c0c4f3](https://github.com/Heey-Global/verity/commit/6c0c4f3d51f338eae6a8350dc5934d3c397c14e0))
* **logs:** link build diagnostics with audit and system logs ([#2031](https://github.com/Heey-Global/verity/issues/2031)) ([8f3a05e](https://github.com/Heey-Global/verity/commit/8f3a05ea6a93ed4036ce20eae7a34f7156d7a5be))


### Bug Fixes

* **backup:** validate frozen Git after GC and dropping alternates ([#2020](https://github.com/Heey-Global/verity/issues/2020)) ([56cb87a](https://github.com/Heey-Global/verity/commit/56cb87a00fb758d0713935794877fb68962410a1))
* **meetings:** add safe correlated online start diagnostics ([#2019](https://github.com/Heey-Global/verity/issues/2019)) ([455057e](https://github.com/Heey-Global/verity/commit/455057efe37b69faa18916d15af2c73efcd8b6c6))
* **meetings:** add safe correlated online start diagnostics ([#2019](https://github.com/Heey-Global/verity/issues/2019)) ([cb7ad49](https://github.com/Heey-Global/verity/commit/cb7ad490cac23a2bada5df2c4e118e6e6dd47108))

## [4.64.0](https://github.com/Heey-Global/verity/compare/v4.63.0...v4.64.0) (2026-10-28)


### Features

* **server:** queue devcontainer builds instead of refusing them as busy ([#2015](https://github.com/Heey-Global/verity/issues/2015)) ([0af2f28](https://github.com/Heey-Global/verity/commit/0af2f289f5eb5d3045ad7e4c335d73aaaf338f69))


### Bug Fixes

* **server:** bound image pulls by progress instead of a fixed 300 s budget ([#2013](https://github.com/Heey-Global/verity/issues/2013)) ([cd5269f](https://github.com/Heey-Global/verity/commit/cd5269f5054a2da54ea2d818dd2f1c284c1fd22d))
* **server:** keep woken Sandboxes on a valid Agent Gateway identity ([#2014](https://github.com/Heey-Global/verity/issues/2014)) ([58326e4](https://github.com/Heey-Global/verity/commit/58326e40311d3df2ae9b1aa79f861a74c1548490))
* **server:** stop one interrupted build from blocking every build on the host ([#2012](https://github.com/Heey-Global/verity/issues/2012)) ([a5a28b5](https://github.com/Heey-Global/verity/commit/a5a28b5b947e36774c06362915300db95a84f7ad))

## [4.63.0](https://github.com/Heey-Global/verity/compare/v4.62.4...v4.63.0) (2026-10-28)


### Features

* **backup:** add encrypted local backups and installer recovery ([#1975](https://github.com/Heey-Global/verity/issues/1975)) ([6d5bc40](https://github.com/Heey-Global/verity/commit/6d5bc40184649e6eeb47f0d519a4ef1e36558379))


### Bug Fixes

* **code-review:** avoid nested Codex sandbox under gVisor ([#2010](https://github.com/Heey-Global/verity/issues/2010)) ([d83f18a](https://github.com/Heey-Global/verity/commit/d83f18a6de463b75c304871a95128378cb3c823f))
* **history:** recover oversized events in bounded chunks ([#2007](https://github.com/Heey-Global/verity/issues/2007)) ([91411a7](https://github.com/Heey-Global/verity/commit/91411a70ccf61236f8171e092f29393717c2fa3b))

## [4.62.4](https://github.com/Heey-Global/verity/compare/v4.62.3...v4.62.4) (2026-10-28)


### Bug Fixes

* **release:** recover a missing release PR two minutes after a lost push ([#2000](https://github.com/Heey-Global/verity/issues/2000)) ([20f5192](https://github.com/Heey-Global/verity/commit/20f51920f6afc964f53798c7ce43bfb97f9e287c))
* **server:** size build storage admission from measured image size ([#2004](https://github.com/Heey-Global/verity/issues/2004)) ([ffeebe0](https://github.com/Heey-Global/verity/commit/ffeebe0227fd3053bc2327897dbd3002c283f976))

## [4.62.3](https://github.com/Heey-Global/verity/compare/v4.62.2...v4.62.3) (2026-10-28)


### Bug Fixes

* **server:** run server-started turns for the user behind them ([#1998](https://github.com/Heey-Global/verity/issues/1998)) ([b5b0c16](https://github.com/Heey-Global/verity/commit/b5b0c1619120b176c81cd29f32fb062d48661e56))

## [4.62.2](https://github.com/Heey-Global/verity/compare/v4.62.1...v4.62.2) (2026-10-28)


### Bug Fixes

* **buildkit:** establish the containerd root without a hand-written config ([#1993](https://github.com/Heey-Global/verity/issues/1993)) ([78e806b](https://github.com/Heey-Global/verity/commit/78e806b1e37758b470cce54595f47f5248895114))
* **buildkit:** read the containerd root from the daemon Docker uses ([#1995](https://github.com/Heey-Global/verity/issues/1995)) ([eefd33b](https://github.com/Heey-Global/verity/commit/eefd33b85bfbd08243bb4965c30f36ae83f0db8a))
* **server:** admit builds on measured storage with an overlay-sized estimate ([#1994](https://github.com/Heey-Global/verity/issues/1994)) ([177714e](https://github.com/Heey-Global/verity/commit/177714e5bb36da6ffa86c177aac1e5bd8a98d0bd))
* **server:** keep the BuildKit cause when a devcontainer build fails ([#1992](https://github.com/Heey-Global/verity/issues/1992)) ([51930fd](https://github.com/Heey-Global/verity/commit/51930fd6cde6707a4710393d5e5d552cb928af23))

## [4.62.1](https://github.com/Heey-Global/verity/compare/v4.62.0...v4.62.1) (2026-10-27)


### Bug Fixes

* **server:** build unmanaged on hosts without build admission provisioning ([#1983](https://github.com/Heey-Global/verity/issues/1983)) ([a92816a](https://github.com/Heey-Global/verity/commit/a92816a8382fa5f5159f1296c59e2b2e96f2cc79))

## [4.62.0](https://github.com/Heey-Global/verity/compare/v4.61.0...v4.62.0) (2026-10-27)


### Features

* **audit:** add administrator logs for project image operations ([#1977](https://github.com/Heey-Global/verity/issues/1977)) ([3ef0ba7](https://github.com/Heey-Global/verity/commit/3ef0ba792b9ca14728e8df2effac2362c12d9a2a))
* **buildkit:** manage build storage and reconcile overlayfs through signed releases ([#1981](https://github.com/Heey-Global/verity/issues/1981)) ([22b6328](https://github.com/Heey-Global/verity/commit/22b63288c8b5fb323e87ff1199c0760b72631b8b))
* **server:** derive a meeting result after a live meeting ends ([#1978](https://github.com/Heey-Global/verity/issues/1978)) ([06aa780](https://github.com/Heey-Global/verity/commit/06aa780a57f9b478f70143b1319b7a3d9b667759))


### Bug Fixes

* **deps:** patch mobile XML, UUID and RSA dependencies ([#1965](https://github.com/Heey-Global/verity/issues/1965)) ([79d4326](https://github.com/Heey-Global/verity/commit/79d4326f3d7addef1a80d5b749add8a5edac3611))
* **server:** revalidate execution and provider authority ([#1971](https://github.com/Heey-Global/verity/issues/1971)) ([ceb7048](https://github.com/Heey-Global/verity/commit/ceb7048d36f2d5bb0ee542e45e4d5ceca04ac4dd))

## [4.61.0](https://github.com/Heey-Global/verity/compare/v4.60.3...v4.61.0) (2026-10-27)


### Features

* **agent-seed:** ask before installing dependencies and gate every branch ([#1955](https://github.com/Heey-Global/verity/issues/1955)) ([6c279e2](https://github.com/Heey-Global/verity/commit/6c279e2ec4c21e8092ef0d3505ac2f17dd266744))


### Bug Fixes

* **deps:** update agent clis ([#1953](https://github.com/Heey-Global/verity/issues/1953)) ([a7f8db8](https://github.com/Heey-Global/verity/commit/a7f8db805e8d9a6436ad7569af1e51c16c1ef6c8))
* **deps:** update dependency @agentclientprotocol/sdk to v2.0.2 ([#1951](https://github.com/Heey-Global/verity/issues/1951)) ([b1fc169](https://github.com/Heey-Global/verity/commit/b1fc1694320349a24207dca81f5f3a071d4e8b38))
* **meetings:** forward Uplink webhook connection to online meetings ([#1967](https://github.com/Heey-Global/verity/issues/1967)) ([858b735](https://github.com/Heey-Global/verity/commit/858b735ef8245eda3a67dfd0929f9ed0b0b1b9eb))
* **mobile:** start interactive native reads on a dedicated queue ([#1960](https://github.com/Heey-Global/verity/issues/1960)) ([8106af1](https://github.com/Heey-Global/verity/commit/8106af1e3df1db2d6e3fc78cc64d9ea133abf0e0))
* **secrets:** bind Doppler approvals to provider authority ([#1959](https://github.com/Heey-Global/verity/issues/1959)) ([a99166e](https://github.com/Heey-Global/verity/commit/a99166ec0b45ac2d5bb716e8fbd9b275bc50cda1))
* **server:** archive symlinks and generated trees during document migration ([#1961](https://github.com/Heey-Global/verity/issues/1961)) ([b50e0ff](https://github.com/Heey-Global/verity/commit/b50e0ff21e04e1b4b6fc207af960cd549812890d))
* **server:** revoke stale HTTP MCP streams ([#1966](https://github.com/Heey-Global/verity/issues/1966)) ([05b67a8](https://github.com/Heey-Global/verity/commit/05b67a884ade8631375be22588ba55f9d4a1fec0))
* **web:** restore attachments and inverted transcript layout ([#1963](https://github.com/Heey-Global/verity/issues/1963)) ([f36f14b](https://github.com/Heey-Global/verity/commit/f36f14b87d541318534a69ff88f5e17ef3ee32fd))

## [4.60.3](https://github.com/Heey-Global/verity/compare/v4.60.2...v4.60.3) (2026-10-26)


### Performance Improvements

* **buildkit:** layer build snapshots and size builder limits to the host ([#1945](https://github.com/Heey-Global/verity/issues/1945)) ([9174186](https://github.com/Heey-Global/verity/commit/9174186dee79b8db6d59c90e9f9ab438da3519b6))

## [4.60.2](https://github.com/Heey-Global/verity/compare/v4.60.1...v4.60.2) (2026-10-26)


### Bug Fixes

* **buildkit:** run a BuildKit release without the cache-export loop ([#1943](https://github.com/Heey-Global/verity/issues/1943)) ([bdb4b71](https://github.com/Heey-Global/verity/commit/bdb4b715c51654b4d5c200107ac6dfb6193aecf8))
* **deps:** update agent clis ([#1940](https://github.com/Heey-Global/verity/issues/1940)) ([6e6280b](https://github.com/Heey-Global/verity/commit/6e6280b9997e80c7cd27e0af69d3be34672073ef))

## [4.60.1](https://github.com/Heey-Global/verity/compare/v4.60.0...v4.60.1) (2026-10-26)


### Bug Fixes

* **server:** load devcontainer images from a complete archive ([#1938](https://github.com/Heey-Global/verity/issues/1938)) ([fec5666](https://github.com/Heey-Global/verity/commit/fec566610df9481487b503bf36455d7706ed62da))

## [4.60.0](https://github.com/Heey-Global/verity/compare/v4.59.2...v4.60.0) (2026-10-26)


### Features

* **deploy:** deliver devcontainer builder changes through Server updates ([#1935](https://github.com/Heey-Global/verity/issues/1935)) ([cd4cfe2](https://github.com/Heey-Global/verity/commit/cd4cfe21e761a40bf518d0e93b735cf7abff9898))

## [4.59.2](https://github.com/Heey-Global/verity/compare/v4.59.1...v4.59.2) (2026-10-26)


### Bug Fixes

* **buildkit:** give gVisor build steps an isolated, routable network ([#1932](https://github.com/Heey-Global/verity/issues/1932)) ([8fb3556](https://github.com/Heey-Global/verity/commit/8fb3556406d0aa8176f588f343c76ad28c21a266))

## [4.59.1](https://github.com/Heey-Global/verity/compare/v4.59.0...v4.59.1) (2026-10-26)


### Bug Fixes

* **deploy:** provision the gVisor devcontainer builder on managed installations ([#1930](https://github.com/Heey-Global/verity/issues/1930)) ([e4a4de9](https://github.com/Heey-Global/verity/commit/e4a4de91004d75a774a9a13147de88c26d673a17))
* **deps:** update agent clis ([#1921](https://github.com/Heey-Global/verity/issues/1921)) ([78817ef](https://github.com/Heey-Global/verity/commit/78817ef04190af3d20896bab63c04a22bf7cb012))
* **deps:** update dependency @agentclientprotocol/sdk to v2.0.1 ([#1922](https://github.com/Heey-Global/verity/issues/1922)) ([37270b9](https://github.com/Heey-Global/verity/commit/37270b91b56b5abe17e9d26acaeeda1f6c48ddb0))
* **deps:** update dependency expo-server-sdk to v8 ([#1925](https://github.com/Heey-Global/verity/issues/1925)) ([d792523](https://github.com/Heey-Global/verity/commit/d792523f7012482160477274d6f78e8b49880a87))
* **vulnerabilities:** group findings and overview counts by package ([#1929](https://github.com/Heey-Global/verity/issues/1929)) ([d1fb6b4](https://github.com/Heey-Global/verity/commit/d1fb6b49accd6b727aad557651a38613ce86c557))

## [4.59.0](https://github.com/Heey-Global/verity/compare/v4.58.1...v4.59.0) (2026-10-25)


### Features

* **documents:** publish session documents automatically without Git ([#1841](https://github.com/Heey-Global/verity/issues/1841)) ([3f99d75](https://github.com/Heey-Global/verity/commit/3f99d75647ab06e319d122058a170773f965d693))
* **server:** isolate devcontainer builds with gVisor and registry authentication ([#1905](https://github.com/Heey-Global/verity/issues/1905)) ([90b2282](https://github.com/Heey-Global/verity/commit/90b22826a9b54077dddb9202cb651c3245a73e92))
* **server:** retain referenced derived images during cleanup ([#1917](https://github.com/Heey-Global/verity/issues/1917)) ([befe57f](https://github.com/Heey-Global/verity/commit/befe57fba5fc5eed095a528f944acaa76184ad9a))


### Bug Fixes

* **merge:** respect credential permissions and prevent unsafe repair turns ([#1900](https://github.com/Heey-Global/verity/issues/1900)) ([d11ae75](https://github.com/Heey-Global/verity/commit/d11ae754228e2bfc4bd47c908e9aa0e22f22227e))
* **mobile:** defer auxiliary session catalog requests ([#1913](https://github.com/Heey-Global/verity/issues/1913)) ([be4c235](https://github.com/Heey-Global/verity/commit/be4c235d21bd438b1db0d5cd8f2349fc097bfa54))
* **release:** handle Watch archives and transient runtime downloads ([#1901](https://github.com/Heey-Global/verity/issues/1901)) ([cb05f74](https://github.com/Heey-Global/verity/commit/cb05f74c3c6f7f671e10771ba8d38291039f6ebb))
* **server:** reduce query churn and safely maintain host containers ([#1906](https://github.com/Heey-Global/verity/issues/1906)) ([1947cdb](https://github.com/Heey-Global/verity/commit/1947cdb00cbfdbfb5c33f4eba129f71c5e90701a))

## [4.58.1](https://github.com/Heey-Global/verity/compare/v4.58.0...v4.58.1) (2026-10-25)


### Bug Fixes

* **deps:** update dependency @anthropic-ai/claude-code to v2.1.307 ([#1889](https://github.com/Heey-Global/verity/issues/1889)) ([a9441de](https://github.com/Heey-Global/verity/commit/a9441de9b4850268157ac575337f56b12c00e7ca))
* **deps:** update dependency @napi-rs/canvas to v1.0.13 ([#1890](https://github.com/Heey-Global/verity/issues/1890)) ([ae1aceb](https://github.com/Heey-Global/verity/commit/ae1acebf8af1c858aa96313cae7b91b7f25da66b))
* **remote-control:** accept unchanged readiness revisions ([#1896](https://github.com/Heey-Global/verity/issues/1896)) ([84ab4d0](https://github.com/Heey-Global/verity/commit/84ab4d096103f7476ddcbfee07bf7214b9d73453))

## [4.58.0](https://github.com/Heey-Global/verity/compare/v4.57.3...v4.58.0) (2026-10-24)


### Features

* **mobile:** prototype Apple Watch quick capture with iPhone transcription ([#1387](https://github.com/Heey-Global/verity/issues/1387)) ([0f06d68](https://github.com/Heey-Global/verity/commit/0f06d68fc72a4826ba10261b33f8f3a6a7e5918a))


### Bug Fixes

* **release:** bound production recovery by candidate and pipeline ([#1881](https://github.com/Heey-Global/verity/issues/1881)) ([cc6b7e8](https://github.com/Heey-Global/verity/commit/cc6b7e820b32eaa246056636a7370a5799fb46c8))

## [4.57.3](https://github.com/Heey-Global/verity/compare/v4.57.2...v4.57.3) (2026-10-24)


### Bug Fixes

* **merge:** allow mergeable pull requests without CI checks ([#1879](https://github.com/Heey-Global/verity/issues/1879)) ([a6730b1](https://github.com/Heey-Global/verity/commit/a6730b168974b3a2834f0ac95ada94c7873c28e6))

## [4.57.2](https://github.com/Heey-Global/verity/compare/v4.57.1...v4.57.2) (2026-10-24)


### Bug Fixes

* **release:** recover missing OTA candidate PR associations ([#1873](https://github.com/Heey-Global/verity/issues/1873)) ([5b29863](https://github.com/Heey-Global/verity/commit/5b29863bc764607f8b6d0badfb039eb009dc4169))
* **security:** classify and group vulnerability scan findings ([#1870](https://github.com/Heey-Global/verity/issues/1870)) ([d55f2bf](https://github.com/Heey-Global/verity/commit/d55f2bfb3d7f189dbf7f83d82efdcae50c3e0b9b))

## [4.57.1](https://github.com/Heey-Global/verity/compare/v4.57.0...v4.57.1) (2026-10-24)


### Bug Fixes

* **deps:** patch body-parser and ctutils vulnerabilities ([#1866](https://github.com/Heey-Global/verity/issues/1866)) ([3cf1c65](https://github.com/Heey-Global/verity/commit/3cf1c65e20978b8035f00d66767f68e7394c7b8e))
* **forgejo:** support brokered TLS connections to IP addresses ([#1869](https://github.com/Heey-Global/verity/issues/1869)) ([67cf874](https://github.com/Heey-Global/verity/commit/67cf8743b591b96773aa162b97d2eec876bdd901))

## [4.57.0](https://github.com/Heey-Global/verity/compare/v4.56.1...v4.57.0) (2026-10-24)


### Features

* **security:** expose scoped vulnerability scans to agents ([#1854](https://github.com/Heey-Global/verity/issues/1854)) ([6e789f9](https://github.com/Heey-Global/verity/commit/6e789f95e655d1bb77104b38cb2096208c00cdcb))


### Bug Fixes

* **deps:** bump body-parser ([#1857](https://github.com/Heey-Global/verity/issues/1857)) ([76e5af5](https://github.com/Heey-Global/verity/commit/76e5af5558babda4cf0d369618645fcf5c1239aa))
* **forgejo:** preserve broker context in agent environments ([#1858](https://github.com/Heey-Global/verity/issues/1858)) ([eb4fd58](https://github.com/Heey-Global/verity/commit/eb4fd58499a658632027cc726a2aa8a9de704a07))
* **release:** defer OTA promotion until native production publication ([#1853](https://github.com/Heey-Global/verity/issues/1853)) ([eb0b37d](https://github.com/Heey-Global/verity/commit/eb0b37d4b23733c409269066b4dfecd5335b21f5))

## [4.56.1](https://github.com/Heey-Global/verity/compare/v4.56.0...v4.56.1) (2026-10-24)


### Bug Fixes

* **deps:** use patched zod in Expo CLI ([#1848](https://github.com/Heey-Global/verity/issues/1848)) ([e85a5d8](https://github.com/Heey-Global/verity/commit/e85a5d87d0b5388e753c041d0dcd2e8fa18b43d3))

## [4.56.0](https://github.com/Heey-Global/verity/compare/v4.55.0...v4.56.0) (2026-10-24)


### Features

* **diagnostics:** add selected recording admission and bounded attempt ([#1831](https://github.com/Heey-Global/verity/issues/1831)) ([0f29617](https://github.com/Heey-Global/verity/commit/0f29617d2659eacc68f36dd30df86b70cd8772fb))
* **scripts:** render App Store screenshots from the web demo ([#1830](https://github.com/Heey-Global/verity/issues/1830)) ([9db4040](https://github.com/Heey-Global/verity/commit/9db40409cb04ba52d86ab461f29297b19dfe2b49))
* **security:** improve vulnerability indicators and scan lifecycle ([#1828](https://github.com/Heey-Global/verity/issues/1828)) ([079ec9f](https://github.com/Heey-Global/verity/commit/079ec9f7258b44b7c938f577e602e79643e4f62e))
* **security:** integrate scan UI and harden release handoff ([#1824](https://github.com/Heey-Global/verity/issues/1824)) ([b7870c1](https://github.com/Heey-Global/verity/commit/b7870c1a4fa840e3736e8c6e49f669f628e03474))


### Bug Fixes

* **deps:** bump fast-uri ([#1843](https://github.com/Heey-Global/verity/issues/1843)) ([45c4d73](https://github.com/Heey-Global/verity/commit/45c4d736465fd386bd4c7cf7faa0daba94c9ac3f))
* **deps:** bump fast-uri ([#1844](https://github.com/Heey-Global/verity/issues/1844)) ([3837025](https://github.com/Heey-Global/verity/commit/38370259a8c5677f3d2cc1b9fc15f42bac9a5ede))
* **deps:** update agent clis ([#1835](https://github.com/Heey-Global/verity/issues/1835)) ([3a70a76](https://github.com/Heey-Global/verity/commit/3a70a764e780cd4b415d4384a6bc3b031b803e28))
* **deps:** update dependency @napi-rs/canvas to v1.0.12 ([#1836](https://github.com/Heey-Global/verity/issues/1836)) ([2beb867](https://github.com/Heey-Global/verity/commit/2beb867c05001019ebdd3dd601431db9c745828c))
* **forgejo:** isolate session credentials and authenticate worktree fetches ([#1839](https://github.com/Heey-Global/verity/issues/1839)) ([f29de54](https://github.com/Heey-Global/verity/commit/f29de54691ca4a59ba881341727856a6bf00e5e2))
* **release:** author release PRs as the release app ([#1832](https://github.com/Heey-Global/verity/issues/1832)) ([9094de4](https://github.com/Heey-Global/verity/commit/9094de4ade67f5f6043146cd58c4c84c8b4565e5))
* **release:** read app ID from the configured secret ([#1846](https://github.com/Heey-Global/verity/issues/1846)) ([2cc864c](https://github.com/Heey-Global/verity/commit/2cc864c19a7148933976ff5b1327d6399ddb858d))
* **session:** release session homes after interrupted agent exits ([#1845](https://github.com/Heey-Global/verity/issues/1845)) ([cd70366](https://github.com/Heey-Global/verity/commit/cd7036602077ef09339498ff064b25f6ffceec26))

## [4.55.0](https://github.com/Heey-Global/verity/compare/v4.54.0...v4.55.0) (2026-10-23)


### Features

* **sandbox:** install pinned OSV vulnerability scanner ([#1816](https://github.com/Heey-Global/verity/issues/1816)) ([f75c925](https://github.com/Heey-Global/verity/commit/f75c925f7be824154cf807198335be4ebdfc86b6))
* **security:** add vulnerability scan storage and service ([#1817](https://github.com/Heey-Global/verity/issues/1817)) ([a852db4](https://github.com/Heey-Global/verity/commit/a852db4ac25a8ff0a70f6999f5145ed5b5da76df))
* **security:** add vulnerability scan storage and service ([#1817](https://github.com/Heey-Global/verity/issues/1817)) ([a7d6fbf](https://github.com/Heey-Global/verity/commit/a7d6fbf2d6e981030223db24bfa3f60419fa507c))
* **security:** scan session changes and surface vulnerability diffs ([#1819](https://github.com/Heey-Global/verity/issues/1819)) ([6275bce](https://github.com/Heey-Global/verity/commit/6275bce4878566b2816e7f3a2b63bc5bf5dab32a))


### Bug Fixes

* **sandbox:** let nested sandboxes map their uid and use a private /tmp ([#1815](https://github.com/Heey-Global/verity/issues/1815)) ([2e9216e](https://github.com/Heey-Global/verity/commit/2e9216e93fb0ac77df85e3805d386e6d08f41318))

## [4.54.0](https://github.com/Heey-Global/verity/compare/v4.53.0...v4.54.0) (2026-10-23)


### Features

* **forgejo:** integrate connections and mobile repository workflows ([#1805](https://github.com/Heey-Global/verity/issues/1805)) ([5ebd077](https://github.com/Heey-Global/verity/commit/5ebd0778c995deb3be62dc424b7e980381fa6886))


### Bug Fixes

* **deps:** update agent clis ([#1800](https://github.com/Heey-Global/verity/issues/1800)) ([ad920df](https://github.com/Heey-Global/verity/commit/ad920dff37bd82e9b3dc5e2016c35d8dabe9f511))
* **release:** refresh stale staging release proposals ([#1791](https://github.com/Heey-Global/verity/issues/1791)) ([aa58b8d](https://github.com/Heey-Global/verity/commit/aa58b8d91a072d3c794336a4af9535cc4c0ebd87))

## [4.53.0](https://github.com/Heey-Global/verity/compare/v4.52.1...v4.53.0) (2026-10-22)


### Features

* **updates:** recover stuck updates from the app ([#1768](https://github.com/Heey-Global/verity/issues/1768)) ([699be3a](https://github.com/Heey-Global/verity/commit/699be3ad1a7d2e013989441f574de1b3390752af))


### Bug Fixes

* **deps:** update dependency @anthropic-ai/claude-code to v2.1.303 ([#1774](https://github.com/Heey-Global/verity/issues/1774)) ([5bc1e31](https://github.com/Heey-Global/verity/commit/5bc1e316415b1f4faced76ac3b3010f4663e6ecf))
* **github:** guard PR creation against session branch mismatches ([#1777](https://github.com/Heey-Global/verity/issues/1777)) ([0526fbc](https://github.com/Heey-Global/verity/commit/0526fbca33f26165dfaf214a8e39272012ad551b))
* **sandbox:** let confined agents start nested sandboxes under gVisor ([#1767](https://github.com/Heey-Global/verity/issues/1767)) ([2c90f63](https://github.com/Heey-Global/verity/commit/2c90f63ce173b506ada6d36a26dcc1c5c6f8ec51))

## [4.52.1](https://github.com/Heey-Global/verity/compare/v4.52.0...v4.52.1) (2026-10-21)


### Bug Fixes

* **deps:** bump hono from 4.13.7 to 4.13.13 ([#1758](https://github.com/Heey-Global/verity/issues/1758)) ([27d0064](https://github.com/Heey-Global/verity/commit/27d0064dad64dab50f0492bca9c852463187387f))
* **deps:** bump vite from 8.3.0 to 8.3.4 ([#1744](https://github.com/Heey-Global/verity/issues/1744)) ([74e8b17](https://github.com/Heey-Global/verity/commit/74e8b17fcc76dc5823386ef591b5cdf9eb310af4))
* **deps:** update agent clis ([#1751](https://github.com/Heey-Global/verity/issues/1751)) ([528c32d](https://github.com/Heey-Global/verity/commit/528c32d9a8cafd75f9f7a2fe47fc3c3785e411ec))
* **deps:** update dependency @agentclientprotocol/sdk to v1.9.0 ([#1752](https://github.com/Heey-Global/verity/issues/1752)) ([428c09a](https://github.com/Heey-Global/verity/commit/428c09a9831a5333251f6edfc37a26a0285c348c))
* **deps:** update dependency kysely to v0.29.7 ([#1749](https://github.com/Heey-Global/verity/issues/1749)) ([8856d92](https://github.com/Heey-Global/verity/commit/8856d92dec7d00d1ec11c5994f6bc495995cc5ec))
* **release:** use pushed manifest digests in self-update smoke ([#1760](https://github.com/Heey-Global/verity/issues/1760)) ([216ef17](https://github.com/Heey-Global/verity/commit/216ef1770bce1d55d4b7424cc29b0d9b562a41af))

## [4.52.0](https://github.com/Heey-Global/verity/compare/v4.51.8...v4.52.0) (2026-10-21)


### Features

* **preview:** record the edge side of the connector heartbeat ([#1756](https://github.com/Heey-Global/verity/issues/1756)) ([f937fe4](https://github.com/Heey-Global/verity/commit/f937fe46af2eb2d536f4e1f28c82f8c7634c76f3))


### Bug Fixes

* **preview:** tolerate brief public share tunnel gaps ([#1757](https://github.com/Heey-Global/verity/issues/1757)) ([d6e9aa7](https://github.com/Heey-Global/verity/commit/d6e9aa71b05af2a84ecfee20a63ea7b871a19226))
* **release:** recover missing OTA merge PR associations ([#1742](https://github.com/Heey-Global/verity/issues/1742)) ([59d6948](https://github.com/Heey-Global/verity/commit/59d6948e0fd13b55f3a1569d1bf8d8353e7b7422))
* **updater:** resume companion reconciliation after quick retries ([#1754](https://github.com/Heey-Global/verity/issues/1754)) ([17f9842](https://github.com/Heey-Global/verity/commit/17f9842a7e28eac880be417ec4408feeb58248d7))

## [4.51.8](https://github.com/Heey-Global/verity/compare/v4.51.7...v4.51.8) (2026-10-20)


### Bug Fixes

* **github:** explain and recover missing commit-status permissions ([#1737](https://github.com/Heey-Global/verity/issues/1737)) ([2a2b781](https://github.com/Heey-Global/verity/commit/2a2b7813df93f27a68b92123b3399fe9492545d9))
* **session:** persist and isolate native backend homes ([#1740](https://github.com/Heey-Global/verity/issues/1740)) ([313cd10](https://github.com/Heey-Global/verity/commit/313cd1006d5785780b97da48fca3bb02d5215430))

## [4.51.7](https://github.com/Heey-Global/verity/compare/v4.51.6...v4.51.7) (2026-10-20)


### Bug Fixes

* **release:** recover missing server release planning ([#1730](https://github.com/Heey-Global/verity/issues/1730)) ([0a84f56](https://github.com/Heey-Global/verity/commit/0a84f56d151dfbea476494018798d1e940f78b35))
* **server:** keep project repairs running when a preview share cannot be served or stopped ([#1734](https://github.com/Heey-Global/verity/issues/1734)) ([9c6f63b](https://github.com/Heey-Global/verity/commit/9c6f63bb4505b0f110eb259387f655234710ea11))
* **server:** replace sandboxes whose stale gVisor filestore blocks start ([#1733](https://github.com/Heey-Global/verity/issues/1733)) ([e6b1576](https://github.com/Heey-Global/verity/commit/e6b157612d7fc14a94ecb5746ecd5925ff0c86c3))
* **session:** recover Codex sessions whose thread Codex no longer finds ([#1732](https://github.com/Heey-Global/verity/issues/1732)) ([16ca3fa](https://github.com/Heey-Global/verity/commit/16ca3faaf26dfcfbd0278ad344de31531c08040f))

## [4.51.6](https://github.com/Heey-Global/verity/compare/v4.51.5...v4.51.6) (2026-10-20)


### Bug Fixes

* **server:** restore Codex rollouts under the name Codex resumes ([#1728](https://github.com/Heey-Global/verity/issues/1728)) ([3f0f259](https://github.com/Heey-Global/verity/commit/3f0f259404b9a3d9b958b3f1b38e186b6f1c9ff1))

## [4.51.5](https://github.com/Heey-Global/verity/compare/v4.51.4...v4.51.5) (2026-10-19)


### Bug Fixes

* **session:** keep the reason an ACP agent gives in its error data ([#1726](https://github.com/Heey-Global/verity/issues/1726)) ([4bb4bed](https://github.com/Heey-Global/verity/commit/4bb4beddd1d3c4a9418bb69dea4f7592b6bb74b6))

## [4.51.4](https://github.com/Heey-Global/verity/compare/v4.51.3...v4.51.4) (2026-10-19)


### Bug Fixes

* **session:** recover Codex sessions bound to a thread that cannot load ([#1724](https://github.com/Heey-Global/verity/issues/1724)) ([80aa401](https://github.com/Heey-Global/verity/commit/80aa4018cad2c28e9b3d3fc6976567d4c7e0be38))

## [4.51.3](https://github.com/Heey-Global/verity/compare/v4.51.2...v4.51.3) (2026-10-19)


### Bug Fixes

* **preview:** let pending heartbeat replies win over stalled deadlines ([#1721](https://github.com/Heey-Global/verity/issues/1721)) ([e5a3a57](https://github.com/Heey-Global/verity/commit/e5a3a5770db69bae877b59ba14ce32eeb2748dca))
* **session:** keep the error above an agent's exit stack in crash details ([#1723](https://github.com/Heey-Global/verity/issues/1723)) ([b4ec21e](https://github.com/Heey-Global/verity/commit/b4ec21e321c7010d68656da6c79642fe546b79ad))

## [4.51.2](https://github.com/Heey-Global/verity/compare/v4.51.1...v4.51.2) (2026-10-19)


### Bug Fixes

* **agents:** give Codex a writable installation id ([#1719](https://github.com/Heey-Global/verity/issues/1719)) ([a345fd8](https://github.com/Heey-Global/verity/commit/a345fd8d685f037152bfd2a623ea36a56fa2427a))

## [4.51.1](https://github.com/Heey-Global/verity/compare/v4.51.0...v4.51.1) (2026-10-19)


### Bug Fixes

* **deps:** update agent clis ([#1711](https://github.com/Heey-Global/verity/issues/1711)) ([55547b0](https://github.com/Heey-Global/verity/commit/55547b0f8a21c8d5abd420466c968fda8f847697))
* **session:** keep Claude turns running when AGENTS.md is unreadable ([#1718](https://github.com/Heey-Global/verity/issues/1718)) ([b6db4b8](https://github.com/Heey-Global/verity/commit/b6db4b8b6545cddec27ad0b10c8f6e72e563ae35))

## [4.51.0](https://github.com/Heey-Global/verity/compare/v4.50.1...v4.51.0) (2026-10-18)


### Features

* **website:** open the homepage with the three promises behind the headline ([#1694](https://github.com/Heey-Global/verity/issues/1694)) ([6425fd8](https://github.com/Heey-Global/verity/commit/6425fd8248da152e4d015497065e5ce229649e79))


### Bug Fixes

* **agents:** enforce shared configuration and planning boundaries ([#1706](https://github.com/Heey-Global/verity/issues/1706)) ([aa71a4e](https://github.com/Heey-Global/verity/commit/aa71a4e02579764d12bd61d73115be514c03ca5a))
* **deps:** update dependency @anthropic-ai/claude-code to v2.1.300 ([#1698](https://github.com/Heey-Global/verity/issues/1698)) ([6820a80](https://github.com/Heey-Global/verity/commit/6820a8025fae6e7e0c08eef16f2d412637b09c15))
* **deps:** update dependency sanitize-html to v2.18.1 ([#1699](https://github.com/Heey-Global/verity/issues/1699)) ([580d818](https://github.com/Heey-Global/verity/commit/580d81843ffd9f054e4c0a5bc8ca61babb6d5199))

## [4.50.1](https://github.com/Heey-Global/verity/compare/v4.50.0...v4.50.1) (2026-10-17)


### Bug Fixes

* **mobile:** prevent late attachment from reviving stopped tunnel ([#1689](https://github.com/Heey-Global/verity/issues/1689)) ([13b1b13](https://github.com/Heey-Global/verity/commit/13b1b1328016fee67ea292d959aea431037fb8c2))

## [4.50.0](https://github.com/Heey-Global/verity/compare/v4.49.0...v4.50.0) (2026-10-17)


### Features

* **gmail:** attach workspace files to agent drafts ([#1678](https://github.com/Heey-Global/verity/issues/1678)) ([867af92](https://github.com/Heey-Global/verity/commit/867af92a3cf490c32eb273043d9383115f80f896))
* **google:** connect Google accounts with a single consent ([08fa71a](https://github.com/Heey-Global/verity/commit/08fa71af688e53fce828bd0477b86230e29f8f0e))


### Bug Fixes

* **deps:** update agent clis ([#1675](https://github.com/Heey-Global/verity/issues/1675)) ([42d3f7f](https://github.com/Heey-Global/verity/commit/42d3f7ffeea14894ac30f0bc71c2b893547fae54))
* **deps:** update dependency @fastify/compress to v9.2.2 ([#1671](https://github.com/Heey-Global/verity/issues/1671)) ([fad7303](https://github.com/Heey-Global/verity/commit/fad7303d95779bae58471c012c67122e553ef2f1))
* **deps:** update dependency fastify to v5.12.7 ([#1672](https://github.com/Heey-Global/verity/issues/1672)) ([d1bcc7b](https://github.com/Heey-Global/verity/commit/d1bcc7b34f9da227d1a5341d721bed1181df1af6))

## [4.49.0](https://github.com/Heey-Global/verity/compare/v4.48.1...v4.49.0) (2026-10-16)


### Features

* **gmail:** support agent attachment downloads ([#1667](https://github.com/Heey-Global/verity/issues/1667)) ([ff57b1b](https://github.com/Heey-Global/verity/commit/ff57b1b2101e8ca03bed10851ef960ed23aeb8d7))
* **website:** render product images from the app and rebuild the homepage ([#1657](https://github.com/Heey-Global/verity/issues/1657)) ([79eac56](https://github.com/Heey-Global/verity/commit/79eac56417ef70c019c71a18f401f5e1666b9c23))


### Bug Fixes

* **deps:** update dependency zod to v4.6.7 ([#1661](https://github.com/Heey-Global/verity/issues/1661)) ([c253e3d](https://github.com/Heey-Global/verity/commit/c253e3d70851ff52832e486d89ee8d2064467f1d))

## [4.48.1](https://github.com/Heey-Global/verity/compare/v4.48.0...v4.48.1) (2026-10-16)


### Bug Fixes

* **preview:** identify heartbeat timeout phases ([#1665](https://github.com/Heey-Global/verity/issues/1665)) ([1fec5b0](https://github.com/Heey-Global/verity/commit/1fec5b0173e307199a43c4cdfb56bb26594dd157))

## [4.48.0](https://github.com/Heey-Global/verity/compare/v4.47.3...v4.48.0) (2026-10-15)


### Features

* **google:** support multiple accounts across Workspace ([#1654](https://github.com/Heey-Global/verity/issues/1654)) ([064049f](https://github.com/Heey-Global/verity/commit/064049f0353b04d87565deb41b3558b4b0772b1a))


### Bug Fixes

* **preview:** queue request bursts before rejecting traffic ([#1655](https://github.com/Heey-Global/verity/issues/1655)) ([21973cf](https://github.com/Heey-Global/verity/commit/21973cff250ac99f7f559f16a4999f09dbe63a9d))

## [4.47.3](https://github.com/Heey-Global/verity/compare/v4.47.2...v4.47.3) (2026-10-15)


### Bug Fixes

* **deps:** update dependency opencode-ai to v1.19.0 ([#1649](https://github.com/Heey-Global/verity/issues/1649)) ([7bb3636](https://github.com/Heey-Global/verity/commit/7bb3636412e10e22ce1d482fad21a98cb75af4aa))
* **deps:** update dependency zod to v4.6.6 ([#1648](https://github.com/Heey-Global/verity/issues/1648)) ([b29dffc](https://github.com/Heey-Global/verity/commit/b29dffc9ccf5011dffc3c51ed840bcfac325fffb))
* **preview:** accept project dependency volumes ([#1653](https://github.com/Heey-Global/verity/issues/1653)) ([924be1f](https://github.com/Heey-Global/verity/commit/924be1faca102400257a6cc18cde68465d46e571))

## [4.47.2](https://github.com/Heey-Global/verity/compare/v4.47.1...v4.47.2) (2026-10-14)


### Bug Fixes

* **preview:** recheck connector pressure after another stream's writes drain ([#1642](https://github.com/Heey-Global/verity/issues/1642)) ([3f820af](https://github.com/Heey-Global/verity/commit/3f820af442cdd0ed9449df7fa5e5a41347f916d8))
* **server:** restore retained key access during sandbox wake ([#1645](https://github.com/Heey-Global/verity/issues/1645)) ([97464a3](https://github.com/Heey-Global/verity/commit/97464a377102af94d273fe32fc3ef2d13e237600))
* **session:** preserve context across all backend switches ([#1643](https://github.com/Heey-Global/verity/issues/1643)) ([5bf6b01](https://github.com/Heey-Global/verity/commit/5bf6b016af855ed319ed51b5a0f36263554a59e9))

## [4.47.1](https://github.com/Heey-Global/verity/compare/v4.47.0...v4.47.1) (2026-10-14)


### Bug Fixes

* **diagnostics:** capture selected sessions with fresh readiness ([#1639](https://github.com/Heey-Global/verity/issues/1639)) ([40e9194](https://github.com/Heey-Global/verity/commit/40e9194ff92ceecc7ff94e030fe60387eb1aa777))
* **server:** recover sandbox wakes after updates ([#1637](https://github.com/Heey-Global/verity/issues/1637)) ([7c67eec](https://github.com/Heey-Global/verity/commit/7c67eecb1f12f24ba3033eca4797885b096de33f))

## [4.47.0](https://github.com/Heey-Global/verity/compare/v4.46.2...v4.47.0) (2026-10-14)


### Features

* **diagnostics:** verify versioned socket evidence exports ([#1634](https://github.com/Heey-Global/verity/issues/1634)) ([77d5f7a](https://github.com/Heey-Global/verity/commit/77d5f7a04aaede29450da93b9a9ed4b14c3ef109))


### Bug Fixes

* **preview:** bound connector handshakes and diagnose disconnects ([#1632](https://github.com/Heey-Global/verity/issues/1632)) ([7fc3c82](https://github.com/Heey-Global/verity/commit/7fc3c82681f25f4dadd757befb785c26de59a632))

## [4.46.2](https://github.com/Heey-Global/verity/compare/v4.46.1...v4.46.2) (2026-10-14)


### Bug Fixes

* **preview:** preserve POST requests authenticated by query PIN ([#1630](https://github.com/Heey-Global/verity/issues/1630)) ([d03c452](https://github.com/Heey-Global/verity/commit/d03c4521855f262c372cbfd1ab4f995ddf8f082f))

## [4.46.1](https://github.com/Heey-Global/verity/compare/v4.46.0...v4.46.1) (2026-10-14)


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/claude-agent-acp to v0.89.1 ([#1622](https://github.com/Heey-Global/verity/issues/1622)) ([3d20762](https://github.com/Heey-Global/verity/commit/3d2076228f49d0fd5c8146e46dad9085b347fff3))
* **deps:** update dependency @napi-rs/canvas to v1.0.11 ([#1623](https://github.com/Heey-Global/verity/issues/1623)) ([a263150](https://github.com/Heey-Global/verity/commit/a263150fd540b940ffe8f3b672b580ef32bd2847))
* **mobile:** isolate tunnel sends and recover stalled attachments ([#1628](https://github.com/Heey-Global/verity/issues/1628)) ([b842ca6](https://github.com/Heey-Global/verity/commit/b842ca6552ce5d9060452a53eaf75fae23df7549))

## [4.46.0](https://github.com/Heey-Global/verity/compare/v4.45.0...v4.46.0) (2026-10-13)


### Features

* **matrix:** add approval-gated session messaging ([#1604](https://github.com/Heey-Global/verity/issues/1604)) ([ab7f59e](https://github.com/Heey-Global/verity/commit/ab7f59edfd3d401a2f9176913df5b40826338fdf))


### Bug Fixes

* **mobile:** keep concurrent probe failure details together ([#1608](https://github.com/Heey-Global/verity/issues/1608)) ([5f4d1e7](https://github.com/Heey-Global/verity/commit/5f4d1e74cb66eefb5db1302a954c94c070d9c8d7))

## [4.45.0](https://github.com/Heey-Global/verity/compare/v4.44.3...v4.45.0) (2026-10-13)


### Features

* **gmail:** support sender selection and preserve reply identity ([#1599](https://github.com/Heey-Global/verity/issues/1599)) ([8d6e6f6](https://github.com/Heey-Global/verity/commit/8d6e6f6752dd1df6a57f641cc567aa8e929fbf4f))


### Bug Fixes

* **mobile:** preserve safe staging probe failure receipts ([#1603](https://github.com/Heey-Global/verity/issues/1603)) ([ad6454f](https://github.com/Heey-Global/verity/commit/ad6454f469539f93d8205a27febc3f108a8dab08))

## [4.44.3](https://github.com/Heey-Global/verity/compare/v4.44.2...v4.44.3) (2026-10-13)


### Bug Fixes

* **mobile:** adopt upstream Unistyles OTA reload protection ([#1587](https://github.com/Heey-Global/verity/issues/1587)) ([9b31f85](https://github.com/Heey-Global/verity/commit/9b31f85ec4b992ca0bca31b06dc0a95ef74eb61d))
* retain redacted trusted CLI output for authenticated retrieval ([#1593](https://github.com/Heey-Global/verity/issues/1593)) ([4416a71](https://github.com/Heey-Global/verity/commit/4416a71b9fac2c68ddc7336abc3afd8d8db133b3))

## [4.44.2](https://github.com/Heey-Global/verity/compare/v4.44.1...v4.44.2) (2026-10-13)


### Bug Fixes

* **web:** include CSS-variable tint fix in server release ([#1584](https://github.com/Heey-Global/verity/issues/1584)) ([6f94593](https://github.com/Heey-Global/verity/commit/6f945933a1e3f6567225f1a7582f9c784ad55165))

## [4.44.1](https://github.com/Heey-Global/verity/compare/v4.44.0...v4.44.1) (2026-10-13)


### Bug Fixes

* **deps:** update agent clis ([#1575](https://github.com/Heey-Global/verity/issues/1575)) ([c2eb3fd](https://github.com/Heey-Global/verity/commit/c2eb3fd7ba5a0e75345311e656cd9eae19921bee))
* **deps:** update dependency @agentclientprotocol/sdk to v1.8.0 ([#1576](https://github.com/Heey-Global/verity/issues/1576)) ([2f4ce2a](https://github.com/Heey-Global/verity/commit/2f4ce2ab7db266efc857f0b8355d946ec7a777d5))
* **deps:** update dependency @fastify/websocket to v11.3.4 ([#1572](https://github.com/Heey-Global/verity/issues/1572)) ([20cbb84](https://github.com/Heey-Global/verity/commit/20cbb84afd0fe69005a78fe9428acc92741b2959))
* **remote:** align frame validation and add native integration harness ([#1566](https://github.com/Heey-Global/verity/issues/1566)) ([594c288](https://github.com/Heey-Global/verity/commit/594c28892fa54a80c17f502a743ce5bbbaffacbf))

## [4.44.0](https://github.com/Heey-Global/verity/compare/v4.43.2...v4.44.0) (2026-10-12)


### Features

* **preview:** inject alias-bound secrets into managed servers ([#1565](https://github.com/Heey-Global/verity/issues/1565)) ([ca26935](https://github.com/Heey-Global/verity/commit/ca269359a1adbdc341fc3a7e5518861d0f636ddb))

## [4.43.2](https://github.com/Heey-Global/verity/compare/v4.43.1...v4.43.2) (2026-10-12)


### Bug Fixes

* **session:** read private trusted CLI entries as the agent ([#1563](https://github.com/Heey-Global/verity/issues/1563)) ([7cef184](https://github.com/Heey-Global/verity/commit/7cef1844f6aa7e6d0d2666f81d33d551c8fcd337))

## [4.43.1](https://github.com/Heey-Global/verity/compare/v4.43.0...v4.43.1) (2026-10-12)


### Bug Fixes

* **previews:** preserve active shares across system updates ([#1560](https://github.com/Heey-Global/verity/issues/1560)) ([7eba1ae](https://github.com/Heey-Global/verity/commit/7eba1ae1819b3f2aa6f181adf305e0e505f62f47))

## [4.43.0](https://github.com/Heey-Global/verity/compare/v4.42.0...v4.43.0) (2026-10-12)


### Features

* **diagnostics:** record bounded socket and receiver state ([#1557](https://github.com/Heey-Global/verity/issues/1557)) ([a0839a2](https://github.com/Heey-Global/verity/commit/a0839a208d4eea1c266f5d5cc272176308dd86da))


### Bug Fixes

* **session:** preserve entry script filesystem failure codes ([#1558](https://github.com/Heey-Global/verity/issues/1558)) ([ca707f6](https://github.com/Heey-Global/verity/commit/ca707f63fcafbc20611f90f0742ba4204bbb3fc4))
* **session:** retry model capacity failures with system notices ([#1553](https://github.com/Heey-Global/verity/issues/1553)) ([42395f9](https://github.com/Heey-Global/verity/commit/42395f93ee87c0407212d6164242cbc64cad133e))

## [4.42.0](https://github.com/Heey-Global/verity/compare/v4.41.1...v4.42.0) (2026-10-12)


### Features

* **diagnostics:** coordinate App, Core and Uplink recording ([#1546](https://github.com/Heey-Global/verity/issues/1546)) ([fb53784](https://github.com/Heey-Global/verity/commit/fb53784db2be914f711058205f32bdd36c5311d0))

## [4.41.1](https://github.com/Heey-Global/verity/compare/v4.41.0...v4.41.1) (2026-10-12)


### Bug Fixes

* **diagnostics:** simplify recording controls and retain offline evidence ([#1544](https://github.com/Heey-Global/verity/issues/1544)) ([c10c90e](https://github.com/Heey-Global/verity/commit/c10c90eef54fdd30e3c7f82a5455622a6514a02b))

## [4.41.0](https://github.com/Heey-Global/verity/compare/v4.40.0...v4.41.0) (2026-10-12)


### Features

* **mobile:** set type in Inter with the design-system type styles ([#1536](https://github.com/Heey-Global/verity/issues/1536)) ([5b00966](https://github.com/Heey-Global/verity/commit/5b00966a6355c5095574da021cf38795136f9e7c))
* **opencode:** enable Exa web search for custom providers ([#1540](https://github.com/Heey-Global/verity/issues/1540)) ([a164660](https://github.com/Heey-Global/verity/commit/a164660e024fa009ce1cd2b3cbab22c3c4e11c89))


### Bug Fixes

* **deps:** update agent clis ([#1534](https://github.com/Heey-Global/verity/issues/1534)) ([4f6a6a8](https://github.com/Heey-Global/verity/commit/4f6a6a8f83caadf636484671b4f7ebe04760cf84))
* **deps:** update dependency @fastify/compress to v9.2.1 ([#1531](https://github.com/Heey-Global/verity/issues/1531)) ([5691c79](https://github.com/Heey-Global/verity/commit/5691c79150cab6de855e631e3c8112f157d09f62))
* **deps:** update dependency @fastify/rate-limit to v11.2.1 ([#1532](https://github.com/Heey-Global/verity/issues/1532)) ([9f378dc](https://github.com/Heey-Global/verity/commit/9f378dcf5b04817d1c1e6960a0ed44513dd2bb5d))
* **server:** allow Codex standalone web search through gateway ([#1539](https://github.com/Heey-Global/verity/issues/1539)) ([ea9435d](https://github.com/Heey-Global/verity/commit/ea9435de5c1f897b4ab5c89d632654b9f5d1a6da))
* **server:** avoid duplicate builds during forced recreation ([#1543](https://github.com/Heey-Global/verity/issues/1543)) ([5c6f085](https://github.com/Heey-Global/verity/commit/5c6f0851b289310e427a21c4053e2420b09eb9a4))

## [4.40.0](https://github.com/Heey-Global/verity/compare/v4.39.0...v4.40.0) (2026-10-11)


### Features

* **diagnostics:** activate bounded Core recording from paired app ([#1526](https://github.com/Heey-Global/verity/issues/1526)) ([4549449](https://github.com/Heey-Global/verity/commit/454944926224eaada810012559f69965239e159e))


### Bug Fixes

* **uplink:** connect only while effective features need access ([#1519](https://github.com/Heey-Global/verity/issues/1519)) ([e868d76](https://github.com/Heey-Global/verity/commit/e868d766c3d66e8042a39ef8fa0ae48493556f60))

## [4.39.0](https://github.com/Heey-Global/verity/compare/v4.38.2...v4.39.0) (2026-10-11)


### Features

* **diagnostics:** retain bounded remote return-path evidence ([#1520](https://github.com/Heey-Global/verity/issues/1520)) ([3b53db4](https://github.com/Heey-Global/verity/commit/3b53db48d957565e5228eb39d68b5984ef090a94))

## [4.38.2](https://github.com/Heey-Global/verity/compare/v4.38.1...v4.38.2) (2026-10-11)


### Bug Fixes

* **diagnostics:** probe public Core health route ([#1516](https://github.com/Heey-Global/verity/issues/1516)) ([0b0176f](https://github.com/Heey-Global/verity/commit/0b0176f97cf6502e1c4dcef93cd4d00d811c248f))

## [4.38.1](https://github.com/Heey-Global/verity/compare/v4.38.0...v4.38.1) (2026-10-11)


### Bug Fixes

* **deps:** update agent clis ([#1506](https://github.com/Heey-Global/verity/issues/1506)) ([086c5b3](https://github.com/Heey-Global/verity/commit/086c5b3654ee71be20c0b6f1c9fb04e5d7d21f04))
* **diagnostics:** accept completed staging admission before data attachment ([#1513](https://github.com/Heey-Global/verity/issues/1513)) ([0c0ce17](https://github.com/Heey-Global/verity/commit/0c0ce17b1dca37775bd9e372abb1966459b9a390))

## [4.38.0](https://github.com/Heey-Global/verity/compare/v4.37.2...v4.38.0) (2026-10-11)


### Features

* **diagnostics:** restrict alternate Uplink endpoint to selected installation ([#1499](https://github.com/Heey-Global/verity/issues/1499)) ([e80ebaf](https://github.com/Heey-Global/verity/commit/e80ebafbf504616e82efc282327bbef98ad219d1))

## [4.37.2](https://github.com/Heey-Global/verity/compare/v4.37.1...v4.37.2) (2026-10-10)


### Bug Fixes

* **broker:** support merge diagnostics and branch updates ([#1491](https://github.com/Heey-Global/verity/issues/1491)) ([5290c2e](https://github.com/Heey-Global/verity/commit/5290c2ea0ad485f7b9fe1b0a2444f7a51f5d1ae0))
* **release:** recover missing promotion PR associations ([#1493](https://github.com/Heey-Global/verity/issues/1493)) ([96d24af](https://github.com/Heey-Global/verity/commit/96d24af7e45012e8cbb58a22e2ecf016239a893f))

## [4.37.1](https://github.com/Heey-Global/verity/compare/v4.37.0...v4.37.1) (2026-10-10)


### Bug Fixes

* **gateway:** bound the drain's wait for force-closed connections ([#1489](https://github.com/Heey-Global/verity/issues/1489)) ([e094584](https://github.com/Heey-Global/verity/commit/e094584d8c91c359554a4f89a357e90a96e3a5c5))

## [4.37.0](https://github.com/Heey-Global/verity/compare/v4.36.0...v4.37.0) (2026-10-10)


### Features

* **tasks:** streamline spoken capture and scope agent tasks to sessions ([#1472](https://github.com/Heey-Global/verity/issues/1472)) ([5b430ac](https://github.com/Heey-Global/verity/commit/5b430ac30ced9d7f2cf28f2c283a8c81cc7495f0))


### Bug Fixes

* **control:** provide advertised Knowledge and memory capabilities ([#1479](https://github.com/Heey-Global/verity/issues/1479)) ([153b1d1](https://github.com/Heey-Global/verity/commit/153b1d1ae86b6bd879b335293cec8b020220e57c))
* **server:** detect PR merge conflicts while CI is running ([#1471](https://github.com/Heey-Global/verity/issues/1471)) ([1103167](https://github.com/Heey-Global/verity/commit/11031675652c9a98c8ca9cb428111ddc329bd432))
* **session:** allow runner to read staged image attachments ([#1486](https://github.com/Heey-Global/verity/issues/1486)) ([0cc9a60](https://github.com/Heey-Global/verity/commit/0cc9a601d4f3f79b2961500600be2d0f893e2a28))
* **session:** stop agent output and activity immediately ([#1480](https://github.com/Heey-Global/verity/issues/1480)) ([d80d19d](https://github.com/Heey-Global/verity/commit/d80d19dde17ce76566bea62abc0945367bafe1ea))

## [4.36.0](https://github.com/Heey-Global/verity/compare/v4.35.0...v4.36.0) (2026-10-10)


### Features

* **gateway:** enable HTTP/2 on the public TLS listener ([#1462](https://github.com/Heey-Global/verity/issues/1462)) ([c832c6e](https://github.com/Heey-Global/verity/commit/c832c6eeb54bf87749490525a14a0fbaf4adb890))
* **meetings:** classify questions and unify research cards ([#1436](https://github.com/Heey-Global/verity/issues/1436)) ([0661e06](https://github.com/Heey-Global/verity/commit/0661e06659c6225abd3ad69f851ec0a84952c117))
* **mobile:** refresh meeting screens and saved cards ([#1467](https://github.com/Heey-Global/verity/issues/1467)) ([c4d92f1](https://github.com/Heey-Global/verity/commit/c4d92f1370cee350d6ce81a6c4874802fa21c917))
* **onboarding:** add first-use hints and welcome tour replay ([#1464](https://github.com/Heey-Global/verity/issues/1464)) ([5251304](https://github.com/Heey-Global/verity/commit/525130482f58c8b210796fe74f0b0443d4bed118))
* **onboarding:** starter project and welcome session for new installations ([#1431](https://github.com/Heey-Global/verity/issues/1431)) ([b4da113](https://github.com/Heey-Global/verity/commit/b4da113047d92d2d660a45a3903a642491ff2793))
* **premium:** add feature switches and dedicated settings flows ([#1461](https://github.com/Heey-Global/verity/issues/1461)) ([6070c6f](https://github.com/Heey-Global/verity/commit/6070c6f9dd1946a7c8969d906650e5a3290894df))
* **sandbox:** offer project dependency release delays ([#1443](https://github.com/Heey-Global/verity/issues/1443)) ([7a5a8ee](https://github.com/Heey-Global/verity/commit/7a5a8ee29459a2421c022815fc9cca848054e7ba))
* **session:** transport runner images through turn-scoped file references ([#1459](https://github.com/Heey-Global/verity/issues/1459)) ([75ffb54](https://github.com/Heey-Global/verity/commit/75ffb541ce7ed745e0124ae0e3ec5d1d0a24f03b))


### Bug Fixes

* **deps:** update agent clis ([#1465](https://github.com/Heey-Global/verity/issues/1465)) ([3f92c35](https://github.com/Heey-Global/verity/commit/3f92c35bcc92d536eee19eb661e43ce2ac5229e1))
* **dev-servers:** forward manager through control-plane composition ([#1463](https://github.com/Heey-Global/verity/issues/1463)) ([09eb68a](https://github.com/Heey-Global/verity/commit/09eb68a942a72b13925e7c2ae1e721f29b843dc9))
* **drive:** require approval for external document reads ([#1452](https://github.com/Heey-Global/verity/issues/1452)) ([126d9b7](https://github.com/Heey-Global/verity/commit/126d9b7a35c0826b522338c0cd6fbdbeaa38845d))
* **mobile:** prioritize session reads over background requests ([#1456](https://github.com/Heey-Global/verity/issues/1456)) ([0048b27](https://github.com/Heey-Global/verity/commit/0048b27167ee89a19d1b7ed8f7ae4b242ff10cea))
* **preview:** isolate core session cookies from local applications ([#1451](https://github.com/Heey-Global/verity/issues/1451)) ([c51dd6d](https://github.com/Heey-Global/verity/commit/c51dd6d528b3ed53d24177e8416867eaf6a7d219))

## [4.35.0](https://github.com/Heey-Global/verity/compare/v4.34.0...v4.35.0) (2026-10-09)


### Features

* **diagnostics:** correlate session switch transport phases ([#1444](https://github.com/Heey-Global/verity/issues/1444)) ([063bed3](https://github.com/Heey-Global/verity/commit/063bed3d9a2efeefb520852488ae74c32d1d82ab))


### Bug Fixes

* **sandbox:** make staged entry directories traversable ([#1440](https://github.com/Heey-Global/verity/issues/1440)) ([9617c48](https://github.com/Heey-Global/verity/commit/9617c48928d904dca2a2ac97a7c2074636a20500))

## [4.34.0](https://github.com/Heey-Global/verity/compare/v4.33.0...v4.34.0) (2026-10-09)


### Features

* **session-links:** allow linking control sessions ([#1434](https://github.com/Heey-Global/verity/issues/1434)) ([4941d84](https://github.com/Heey-Global/verity/commit/4941d84fd198a31025b9740134228ebd5ceff83c))
* **session:** add bounded ACP signal diagnostics ([#1437](https://github.com/Heey-Global/verity/issues/1437)) ([9297197](https://github.com/Heey-Global/verity/commit/9297197305668776a1c7c17d397184a8be0da938))


### Bug Fixes

* **mobile:** prepare dictation before microphone activation ([#1423](https://github.com/Heey-Global/verity/issues/1423)) ([b658103](https://github.com/Heey-Global/verity/commit/b658103bdd29505c28cedf76b2ea9b8e3ee273b6))
* **mobile:** retain stream diagnostics in connection exports ([#1433](https://github.com/Heey-Global/verity/issues/1433)) ([6d2b9ed](https://github.com/Heey-Global/verity/commit/6d2b9ed8bd7a17f956b49c9cb6ffdad859b2102d))
* **runner:** provision script sandbox helper in Control image ([#1429](https://github.com/Heey-Global/verity/issues/1429)) ([03769e9](https://github.com/Heey-Global/verity/commit/03769e93ebbc621b0c36dc4844e70a80d286e328))
* **sandbox:** probe script isolation with trusted CLI privileges ([#1435](https://github.com/Heey-Global/verity/issues/1435)) ([14d2139](https://github.com/Heey-Global/verity/commit/14d2139bcda5d1f5a51c9f17ad24c6af30d40019))
* **server:** restore local project save target in session sandbox ([#1432](https://github.com/Heey-Global/verity/issues/1432)) ([f9f10f4](https://github.com/Heey-Global/verity/commit/f9f10f4f5d9f8dfc66d012ac4c55b86965c77ed5))

## [4.33.0](https://github.com/Heey-Global/verity/compare/v4.32.0...v4.33.0) (2026-10-09)


### Features

* **agent:** add verity_app_help tool with shared app help catalog ([#1415](https://github.com/Heey-Global/verity/issues/1415)) ([3db7e07](https://github.com/Heey-Global/verity/commit/3db7e0774cf3254c98212096d8612ba34ba2f7d1))


### Bug Fixes

* **deps:** update agent clis ([#1403](https://github.com/Heey-Global/verity/issues/1403)) ([abcecd4](https://github.com/Heey-Global/verity/commit/abcecd426c58d144b9e31859086295fe28295598))
* **release:** register tags before builds and guard workflow merges ([#1417](https://github.com/Heey-Global/verity/issues/1417)) ([45f0c8a](https://github.com/Heey-Global/verity/commit/45f0c8a573e251f54684b48eca00888ce36b1c59))
* **session:** verify runner hashes against original frame payloads ([#1420](https://github.com/Heey-Global/verity/issues/1420)) ([162942f](https://github.com/Heey-Global/verity/commit/162942f566586a78d5310a33e76208a14efe609e))

## [4.32.0](https://github.com/Heey-Global/verity/compare/v4.31.0...v4.32.0) (2026-10-09)


### Features

* **mobile:** add bounded DATA lifecycle recordings ([#1408](https://github.com/Heey-Global/verity/issues/1408)) ([ae8fcc2](https://github.com/Heey-Global/verity/commit/ae8fcc2a090e7d12554f4aaabb4bfff87a2e3db4))


### Bug Fixes

* **mobile:** attribute live meeting speakers per word and suggest names from introductions ([#1395](https://github.com/Heey-Global/verity/issues/1395)) ([3593a03](https://github.com/Heey-Global/verity/commit/3593a0391c1703b441cba3da60aacddb475f7d67))
* **mobile:** plan OTA releases while native runtime builds ([#1404](https://github.com/Heey-Global/verity/issues/1404)) ([b9427cb](https://github.com/Heey-Global/verity/commit/b9427cb3193fb5384b42d2865bf2b9ca1ba386e1))
* **mobile:** simplify PR waiting button and slow its indicator ([#1399](https://github.com/Heey-Global/verity/issues/1399)) ([458b29a](https://github.com/Heey-Global/verity/commit/458b29aa5ab06b375d2c33d7a410f1a7b51c9788))

## [4.31.0](https://github.com/Heey-Global/verity/compare/v4.30.0...v4.31.0) (2026-10-09)


### Features

* **mobile:** use SpeechTranscriber with local vocabulary correction ([#1393](https://github.com/Heey-Global/verity/issues/1393)) ([e28551c](https://github.com/Heey-Global/verity/commit/e28551cf683597cf363104cf542f2e3f5d25433e))


### Bug Fixes

* **mobile:** resume OTA planning after native staging publication ([#1392](https://github.com/Heey-Global/verity/issues/1392)) ([6f40f41](https://github.com/Heey-Global/verity/commit/6f40f41687ecff2c03dd2f36b866769050820541))

## [4.30.0](https://github.com/Heey-Global/verity/compare/v4.29.0...v4.30.0) (2026-10-08)


### Features

* **session:** persist agent exit details and redacted stderr on crash ([#1375](https://github.com/Heey-Global/verity/issues/1375)) ([a7e7efc](https://github.com/Heey-Global/verity/commit/a7e7efcbcb8cac943a143fa139409a2a426c6f37))


### Bug Fixes

* **deps:** configure Dependabot security update titles ([#1373](https://github.com/Heey-Global/verity/issues/1373)) ([6832b82](https://github.com/Heey-Global/verity/commit/6832b825b0f024ed441a8f1effc5affc7906c2cb))
* **mobile:** backport safe Expo query serialization ([#1388](https://github.com/Heey-Global/verity/issues/1388)) ([b1de937](https://github.com/Heey-Global/verity/commit/b1de937f738f91dd4e88e9d91f3c53ca19beeb0f))
* **mobile:** decouple staging OTA from production delivery ([#1385](https://github.com/Heey-Global/verity/issues/1385)) ([c7f663d](https://github.com/Heey-Global/verity/commit/c7f663df20fd9d3643956193d91b21eead5b90b0))
* **preview:** include logo in server runtime image ([#1376](https://github.com/Heey-Global/verity/issues/1376)) ([9d21441](https://github.com/Heey-Global/verity/commit/9d21441dfed2acbba3d392313084c4799acd36bf))
* **tasks:** require projects and retire General ([#1383](https://github.com/Heey-Global/verity/issues/1383)) ([b502c48](https://github.com/Heey-Global/verity/commit/b502c486d70dd15000af06076106fa4825f82c59))

## [4.29.0](https://github.com/Heey-Global/verity/compare/v4.28.1...v4.29.0) (2026-10-08)


### Features

* **models:** replace Haiku 4.5 with Haiku 5.5 ([#1363](https://github.com/Heey-Global/verity/issues/1363)) ([ee15eab](https://github.com/Heey-Global/verity/commit/ee15eabd94e5ad6b3aa24e2dabf333ce02864583))


### Bug Fixes

* **release:** sign and verify mobile staging release evidence ([#1362](https://github.com/Heey-Global/verity/issues/1362)) ([91ceff9](https://github.com/Heey-Global/verity/commit/91ceff9777dceee7c049d1db6c93fe9fd1eaa8b9))
* **sessions:** append new sessions after manual ordering ([#1368](https://github.com/Heey-Global/verity/issues/1368)) ([a68e149](https://github.com/Heey-Global/verity/commit/a68e1497c42618efeff7013dc1045853827b397a))

## [4.28.1](https://github.com/Heey-Global/verity/compare/v4.28.0...v4.28.1) (2026-10-08)


### Bug Fixes

* **broker:** support compressed fetch and public Git reads ([#1350](https://github.com/Heey-Global/verity/issues/1350)) ([3d9b62b](https://github.com/Heey-Global/verity/commit/3d9b62b943a2ab3d7476fe64ee87ba9eeab29a6d))

## [4.28.0](https://github.com/Heey-Global/verity/compare/v4.27.0...v4.28.0) (2026-10-08)


### Features

* **mobile:** mark linked sessions with a violet chain icon ([#1338](https://github.com/Heey-Global/verity/issues/1338)) ([3d10fbc](https://github.com/Heey-Global/verity/commit/3d10fbc1ca6ab4e7735625ed48da1cadfeeb500e))
* **projects:** restrict allowed agents per project ([#1326](https://github.com/Heey-Global/verity/issues/1326)) ([e309754](https://github.com/Heey-Global/verity/commit/e30975490d7b637b0bab69299b14ee7a2da039be))
* **tasks:** unify task views and add project GitHub issues ([#1342](https://github.com/Heey-Global/verity/issues/1342)) ([01f8e0b](https://github.com/Heey-Global/verity/commit/01f8e0b66e0fc5977bcd40058276c5882a65f66d))


### Bug Fixes

* **matrix:** recover missing-target edits without endless retries ([#1340](https://github.com/Heey-Global/verity/issues/1340)) ([c401b9f](https://github.com/Heey-Global/verity/commit/c401b9f9f1d24926bccf6a8ed3a332fe5c5160b6))
* **mobile:** apply native patches in local EAS builds ([#1332](https://github.com/Heey-Global/verity/issues/1332)) ([c68855a](https://github.com/Heey-Global/verity/commit/c68855a3cbdfb8ed22031bdf4800b7fd70676d90))
* **preview:** display logo on static preview error pages ([#1333](https://github.com/Heey-Global/verity/issues/1333)) ([50c1459](https://github.com/Heey-Global/verity/commit/50c14599da7fd66fdedefb6d81f6d641c5c813d9))
* **server:** read shared Google Docs links through connected account ([#1346](https://github.com/Heey-Global/verity/issues/1346)) ([ef21624](https://github.com/Heey-Global/verity/commit/ef21624aab03eeb7153f2b7eca3245391970c1e9))
* **server:** reduce session-loading read amplification ([#1345](https://github.com/Heey-Global/verity/issues/1345)) ([62f7c1a](https://github.com/Heey-Global/verity/commit/62f7c1a773b48c9217b90605dc064dbab3bd1872))
* synchronize PR overview markers and immediate status bar ([#1347](https://github.com/Heey-Global/verity/issues/1347)) ([d70103d](https://github.com/Heey-Global/verity/commit/d70103dfafd03f197a6bfa54af0f166f0371be82))

## [4.27.0](https://github.com/Heey-Global/verity/compare/v4.26.0...v4.27.0) (2026-10-08)


### Features

* **meetings:** add Attendee online source to Live Meeting ([#1325](https://github.com/Heey-Global/verity/issues/1325)) ([27f66ba](https://github.com/Heey-Global/verity/commit/27f66ba79dbdc9a602cb229c7b10467503769ec4))


### Bug Fixes

* **planning:** make plan proposals clear and actionable ([#1324](https://github.com/Heey-Global/verity/issues/1324)) ([fd78ac3](https://github.com/Heey-Global/verity/commit/fd78ac3388e089541c1da1d2d6a31c99d00dd11a))
* **review:** recover shallow comparison bases with bounded fetches ([#1330](https://github.com/Heey-Global/verity/issues/1330)) ([c4f29a6](https://github.com/Heey-Global/verity/commit/c4f29a6fbe2b8211ba90a9000fa82e5b77f9a4fa))

## [4.26.0](https://github.com/Heey-Global/verity/compare/v4.25.3...v4.26.0) (2026-10-08)


### Features

* **mobile:** reorder sessions within projects by long press ([#1323](https://github.com/Heey-Global/verity/issues/1323)) ([98c77f3](https://github.com/Heey-Global/verity/commit/98c77f30a6f92203cf48a5cc506e598309193d9e))
* **sessions:** allow linking sessions in the same project ([#1317](https://github.com/Heey-Global/verity/issues/1317)) ([c366cf3](https://github.com/Heey-Global/verity/commit/c366cf3749b2621a3de769e1761122a310192457))


### Bug Fixes

* **broker:** remove sandbox GitHub token issuance ([#1314](https://github.com/Heey-Global/verity/issues/1314)) ([799c268](https://github.com/Heey-Global/verity/commit/799c2689e6f14c5f2c0e065493fcc13c3cc19f01))
* **sandbox:** kill the largest agent command before gVisor's host OOM kill ([#1322](https://github.com/Heey-Global/verity/issues/1322)) ([3be664e](https://github.com/Heey-Global/verity/commit/3be664e9126103d028915f386834ddbf239d0e08))
* **session:** stabilize cancellation, activity and unread indicators ([#1316](https://github.com/Heey-Global/verity/issues/1316)) ([59f357b](https://github.com/Heey-Global/verity/commit/59f357b2e41095590e581e1745118cec6ac78dc7))

## [4.25.3](https://github.com/Heey-Global/verity/compare/v4.25.2...v4.25.3) (2026-10-07)


### Bug Fixes

* **mobile:** preserve Unistyles state during OTA reloads and bound diagnostics ([#1311](https://github.com/Heey-Global/verity/issues/1311)) ([e597a26](https://github.com/Heey-Global/verity/commit/e597a264ca5516b5285b6d4d4864bd3304a7fd63))

## [4.25.2](https://github.com/Heey-Global/verity/compare/v4.25.1...v4.25.2) (2026-10-07)


### Bug Fixes

* **mobile:** stabilize meeting UI and isolate research replies ([#1308](https://github.com/Heey-Global/verity/issues/1308)) ([66ec3d5](https://github.com/Heey-Global/verity/commit/66ec3d567c629c534a8674ae5124809969e1e80d))
* **server:** ignore the legacy managed sandbox PID pin ([#1309](https://github.com/Heey-Global/verity/issues/1309)) ([af81ac0](https://github.com/Heey-Global/verity/commit/af81ac0a6261cf026f5df5957da1392c488a5ccf))
* **session:** require actionable next steps for unfinished outcomes ([#1303](https://github.com/Heey-Global/verity/issues/1303)) ([1caf118](https://github.com/Heey-Global/verity/commit/1caf1184c24395765c3e06b3c8031f065d596b9c))

## [4.25.1](https://github.com/Heey-Global/verity/compare/v4.25.0...v4.25.1) (2026-10-07)


### Bug Fixes

* **provisioner:** raise gVisor PID limits and report pressure ([#1301](https://github.com/Heey-Global/verity/issues/1301)) ([1e4d3a5](https://github.com/Heey-Global/verity/commit/1e4d3a5c49ff26f12fb7d853efca0fc91119161d))

## [4.25.0](https://github.com/Heey-Global/verity/compare/v4.24.1...v4.25.0) (2026-10-07)


### Features

* **tasks:** capture card redesign, shared action menu, agent steps end with their session ([#1292](https://github.com/Heey-Global/verity/issues/1292)) ([bed9367](https://github.com/Heey-Global/verity/commit/bed93677b8d93bf68f12c3d60651394a99ebf995))

## [4.24.1](https://github.com/Heey-Global/verity/compare/v4.24.0...v4.24.1) (2026-10-07)


### Bug Fixes

* **web:** restore layouts and composer behavior and optimize loading ([#1273](https://github.com/Heey-Global/verity/issues/1273)) ([ba34bbb](https://github.com/Heey-Global/verity/commit/ba34bbb6118e5ee92d23ae027dca886c40e94a01))

## [4.24.0](https://github.com/Heey-Global/verity/compare/v4.23.0...v4.24.0) (2026-10-07)


### Features

* **broker:** restore GitHub workflows and scoped GHCR reads ([#1280](https://github.com/Heey-Global/verity/issues/1280)) ([24cbf39](https://github.com/Heey-Global/verity/commit/24cbf395334129654f3931463cbac0037c41668b))


### Bug Fixes

* **release:** recover native staging plans and prevent promotion rollback ([#1274](https://github.com/Heey-Global/verity/issues/1274)) ([adffd1b](https://github.com/Heey-Global/verity/commit/adffd1bd9da542e898acd7e13a849f49866d1aff))
* **session:** retry Codex SQLite backfill initialization timeouts ([#1281](https://github.com/Heey-Global/verity/issues/1281)) ([9967c0d](https://github.com/Heey-Global/verity/commit/9967c0d0b84aff4619b1b11dd67049a0a0e0e027))

## [4.23.0](https://github.com/Heey-Global/verity/compare/v4.22.1...v4.23.0) (2026-10-07)


### Features

* **mobile:** add session favorites, swipe actions and context menu ([#1275](https://github.com/Heey-Global/verity/issues/1275)) ([4b5c745](https://github.com/Heey-Global/verity/commit/4b5c745650a691bcb8cd0d7f9792d055778ced93))
* **tasks:** quieter task surfaces, agent steps apart, bubble physics ([#1276](https://github.com/Heey-Global/verity/issues/1276)) ([f656a4b](https://github.com/Heey-Global/verity/commit/f656a4bf505c977d3fc30e5dcca6ffadd938018c))

## [4.22.1](https://github.com/Heey-Global/verity/compare/v4.22.0...v4.22.1) (2026-10-07)


### Bug Fixes

* **diagnostics:** retain host crash evidence across collector refreshes ([#1272](https://github.com/Heey-Global/verity/issues/1272)) ([60e96ac](https://github.com/Heey-Global/verity/commit/60e96ac71fafb44be6cc9ab1770dfd0bde52a8be))
* **session:** improve knowledge retrieval and concise progress guidance ([#1269](https://github.com/Heey-Global/verity/issues/1269)) ([2e1d901](https://github.com/Heey-Global/verity/commit/2e1d9010663405cdb463c080868ec9074361fd18))

## [4.22.0](https://github.com/Heey-Global/verity/compare/v4.21.1...v4.22.0) (2026-10-07)


### Features

* **live:** replace app polling with shared socket updates ([#1262](https://github.com/Heey-Global/verity/issues/1262)) ([bff9df1](https://github.com/Heey-Global/verity/commit/bff9df116a8175ba29edc07b3c2ba0014213c99f))


### Bug Fixes

* **server:** migrate host diagnostics mounts during managed updates ([#1263](https://github.com/Heey-Global/verity/issues/1263)) ([9935c4a](https://github.com/Heey-Global/verity/commit/9935c4a56aecd955b3276854f56e1aeb32fd9f87))

## [4.21.1](https://github.com/Heey-Global/verity/compare/v4.21.0...v4.21.1) (2026-10-07)


### Bug Fixes

* **release:** preserve native promotion evidence after staging publication ([#1258](https://github.com/Heey-Global/verity/issues/1258)) ([5426c60](https://github.com/Heey-Global/verity/commit/5426c601bec954a266410a916179373b12760718))
* **updater:** re-drive stalled companion reconciliation ([#1259](https://github.com/Heey-Global/verity/issues/1259)) ([02af6db](https://github.com/Heey-Global/verity/commit/02af6dbe5b07945825438d50fe11d5d1c0d19d92))

## [4.21.0](https://github.com/Heey-Global/verity/compare/v4.20.1...v4.21.0) (2026-10-07)


### Features

* **tasks:** add offline capture and task panel ([#1238](https://github.com/Heey-Global/verity/issues/1238)) ([bb922ea](https://github.com/Heey-Global/verity/commit/bb922ead44386bf51f84ea5e7dc88106f6674685))


### Bug Fixes

* **deps:** update dependency @fastify/websocket to v11.3.3 ([#1254](https://github.com/Heey-Global/verity/issues/1254)) ([900c1e1](https://github.com/Heey-Global/verity/commit/900c1e18a65a16f7ac65e46dcdd27312202e65d5))
* **deps:** update dependency graphql to v17 ([#1256](https://github.com/Heey-Global/verity/issues/1256)) ([bf782be](https://github.com/Heey-Global/verity/commit/bf782be7e3422520e66ccc54a50b8d7f55ab4be3))
* **deps:** update dependency pdfjs-dist to v6.4.299 ([#1255](https://github.com/Heey-Global/verity/issues/1255)) ([8e4ef60](https://github.com/Heey-Global/verity/commit/8e4ef60090e7e9b1b156982118671efabdc00c84))
* **diagnostics:** explain unavailable host snapshots ([#1242](https://github.com/Heey-Global/verity/issues/1242)) ([213ec72](https://github.com/Heey-Global/verity/commit/213ec723816c4a2f6bb0c713d064cf37bc0afd76))
* **self-update:** rediscover companions after handoff races ([#1244](https://github.com/Heey-Global/verity/issues/1244)) ([5fb2607](https://github.com/Heey-Global/verity/commit/5fb2607e9594eca9db48d8402559f5f45494c9f9))
* **server:** avoid runner watchdog races during sandbox replacement ([#1257](https://github.com/Heey-Global/verity/issues/1257)) ([d480ac4](https://github.com/Heey-Global/verity/commit/d480ac48985431b3ed980b2b8ff6d404918fba1b))

## [4.20.1](https://github.com/Heey-Global/verity/compare/v4.20.0...v4.20.1) (2026-10-06)


### Bug Fixes

* **preview:** unify detected server controls and require managed starts ([#1237](https://github.com/Heey-Global/verity/issues/1237)) ([98498d1](https://github.com/Heey-Global/verity/commit/98498d17d851cd342a4c8d69fd9796f25be8d838))

## [4.20.0](https://github.com/Heey-Global/verity/compare/v4.19.0...v4.20.0) (2026-10-06)


### Features

* **diagnostics:** expose local and historical runtime evidence ([#1234](https://github.com/Heey-Global/verity/issues/1234)) ([7e39988](https://github.com/Heey-Global/verity/commit/7e3998869cbd828ae355d0c2d72ad0ea77fa6faf))
* **preview:** support PIN authentication for WebSocket upgrades ([#1232](https://github.com/Heey-Global/verity/issues/1232)) ([1099441](https://github.com/Heey-Global/verity/commit/10994411ffe05e9cad9acd6f6d0f3c561a76a27d))


### Bug Fixes

* **broker:** resolve entry-script project paths from the session worktree ([#1233](https://github.com/Heey-Global/verity/issues/1233)) ([d385d82](https://github.com/Heey-Global/verity/commit/d385d82ab5230eead3bd37254d625d457f05cea3))
* **tasks:** preserve captures and secure assignments and attachments ([#1230](https://github.com/Heey-Global/verity/issues/1230)) ([3ab8790](https://github.com/Heey-Global/verity/commit/3ab87905b222d9513c40165d710afcf937195621))

## [4.19.0](https://github.com/Heey-Global/verity/compare/v4.18.0...v4.19.0) (2026-10-06)


### Features

* **live:** use one connection per device and route notifications per user ([#1225](https://github.com/Heey-Global/verity/issues/1225)) ([4b7b173](https://github.com/Heey-Global/verity/commit/4b7b173517c3a62cb7edf33fcb1192d1f4774fe4))

## [4.18.0](https://github.com/Heey-Global/verity/compare/v4.17.0...v4.18.0) (2026-10-06)


### Features

* **tasks:** add durable task persistence and agent access ([#1226](https://github.com/Heey-Global/verity/issues/1226)) ([9f446ec](https://github.com/Heey-Global/verity/commit/9f446ec22f298a086db72803fca1403386075055))


### Bug Fixes

* **session:** restore Claude and OpenCode task checklists ([#1222](https://github.com/Heey-Global/verity/issues/1222)) ([47bdd2c](https://github.com/Heey-Global/verity/commit/47bdd2cb2774ee7e754d3e54303dab4a2c7d54fe))

## [4.17.0](https://github.com/Heey-Global/verity/compare/v4.16.2...v4.17.0) (2026-10-06)


### Features

* **broker:** mediate GitHub sandbox traffic through HTTP secret broker ([#1204](https://github.com/Heey-Global/verity/issues/1204)) ([2ff5ca9](https://github.com/Heey-Global/verity/commit/2ff5ca92923fba2f989be248fcd907545c1ed990))
* **mobile:** compact issue and branch refs in header and overview ([#1215](https://github.com/Heey-Global/verity/issues/1215)) ([e50cf97](https://github.com/Heey-Global/verity/commit/e50cf975272444bf7aeb6e958a756baafb8885cc))
* **web:** ship browser client in Core Docker image ([#1216](https://github.com/Heey-Global/verity/issues/1216)) ([63bb411](https://github.com/Heey-Global/verity/commit/63bb411ecedce8c687a7025f43f9c1af57db2d4e))


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v1.7.0 ([#1194](https://github.com/Heey-Global/verity/issues/1194)) ([7669e6e](https://github.com/Heey-Global/verity/commit/7669e6e896454294b3d136875df25ac06370da76))

## [4.16.2](https://github.com/Heey-Global/verity/compare/v4.16.1...v4.16.2) (2026-10-06)


### Bug Fixes

* **sessions:** restore shared project containers and session worktrees ([#1211](https://github.com/Heey-Global/verity/issues/1211)) ([b4ba92b](https://github.com/Heey-Global/verity/commit/b4ba92b2dacb1e0a4179067b08fe4e643d001319))

## [4.16.1](https://github.com/Heey-Global/verity/compare/v4.16.0...v4.16.1) (2026-10-06)


### Bug Fixes

* **planning:** avoid redundant tool approval for plan presentation ([#1205](https://github.com/Heey-Global/verity/issues/1205)) ([dd64496](https://github.com/Heey-Global/verity/commit/dd644967a88e63d431339724e27c84d2fd63ea54))
* **sandbox:** stop image-update recreate loop for devcontainer projects ([#1210](https://github.com/Heey-Global/verity/issues/1210)) ([34a9429](https://github.com/Heey-Global/verity/commit/34a9429b51884792530b1789d27dbf0e302e35ce))

## [4.16.0](https://github.com/Heey-Global/verity/compare/v4.15.0...v4.16.0) (2026-10-06)


### Features

* **dev-servers:** control server lifetime with Local and Shared online ([#1186](https://github.com/Heey-Global/verity/issues/1186)) ([3e5f978](https://github.com/Heey-Global/verity/commit/3e5f9785bf9415bca531381142fd91133236fd6f))
* **web:** add local browser client with cookie sessions ([#1183](https://github.com/Heey-Global/verity/issues/1183)) ([29f8e70](https://github.com/Heey-Global/verity/commit/29f8e701df3263fe8ad575903fe87456ea61c4ff))


### Bug Fixes

* **push:** alert audibly when the agent waits on the operator ([#1200](https://github.com/Heey-Global/verity/issues/1200)) ([58a9b13](https://github.com/Heey-Global/verity/commit/58a9b138929e0c84c85018855185db6d8e74fcfa))
* **session:** remove missing-image warning ([#1184](https://github.com/Heey-Global/verity/issues/1184)) ([841eb82](https://github.com/Heey-Global/verity/commit/841eb822fe17a4781d161afc25249f616db10ca0))
* **sessions:** isolate session workspaces and Git state ([0d83513](https://github.com/Heey-Global/verity/commit/0d835134034a39ceb47b0f95f450863339385580))

## [4.15.0](https://github.com/Heey-Global/verity/compare/v4.14.0...v4.15.0) (2026-10-05)


### Features

* **dev-servers:** manage session servers from Preview and chat ([#1175](https://github.com/Heey-Global/verity/issues/1175)) ([c8aa031](https://github.com/Heey-Global/verity/commit/c8aa03142ec51b3b454119c334a18ecc7bb186ec))
* **session:** add persistent planning with synchronized plan approvals ([#1163](https://github.com/Heey-Global/verity/issues/1163)) ([c774e2b](https://github.com/Heey-Global/verity/commit/c774e2b218b5fd54d65e7b436cf7ffa882a14d11))


### Bug Fixes

* **matrix:** persist early redactions and reconcile left rooms ([#1172](https://github.com/Heey-Global/verity/issues/1172)) ([f3fac93](https://github.com/Heey-Global/verity/commit/f3fac931958e0c2aae2e5539f9a91d0ecc48eb16))
* **mobile:** keep chat-enabled Google services scoped to the session ([#1171](https://github.com/Heey-Global/verity/issues/1171)) ([7df6fcb](https://github.com/Heey-Global/verity/commit/7df6fcb7676ce21cafcf988e84963e15556a532e))
* **release:** ignore retired OTA publication blockers ([#1173](https://github.com/Heey-Global/verity/issues/1173)) ([67542fa](https://github.com/Heey-Global/verity/commit/67542fad00b18d5176cf1c3b1439635272a2afd2))
* **release:** plan OTA after native runtime advances ([#1170](https://github.com/Heey-Global/verity/issues/1170)) ([1f41199](https://github.com/Heey-Global/verity/commit/1f411999fecb29614969c67d3b17b2b56b748898))

## [4.14.0](https://github.com/Heey-Global/verity/compare/v4.13.0...v4.14.0) (2026-10-05)


### Features

* **release:** allow manual native mobile release planning ([#1158](https://github.com/Heey-Global/verity/issues/1158)) ([9372243](https://github.com/Heey-Global/verity/commit/93722435260c4ee57d63ac29a1c17757b0bf55d8))

## [4.13.0](https://github.com/Heey-Global/verity/compare/v4.12.0...v4.13.0) (2026-10-05)


### Features

* **mobile:** open a session's preview from its list row ([#1154](https://github.com/Heey-Global/verity/issues/1154)) ([c2bb622](https://github.com/Heey-Global/verity/commit/c2bb6222e42074df4d70efddda250aa1c4b319fe))
* **remote:** add correlated Core transport diagnostics ([#1150](https://github.com/Heey-Global/verity/issues/1150)) ([809a201](https://github.com/Heey-Global/verity/commit/809a201fe4553fdb8ea8da7183b2e9b844b9b220))
* **session:** show agent plans as a live checklist ([#1148](https://github.com/Heey-Global/verity/issues/1148)) ([45ead02](https://github.com/Heey-Global/verity/commit/45ead02bb1cd547547970e655e59f318153d757f))


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v1.6.0 ([#1137](https://github.com/Heey-Global/verity/issues/1137)) ([0667313](https://github.com/Heey-Global/verity/commit/0667313a9f9260a1b1c714531318e942de3d8773))
* **matrix:** identify rejected event imports in server logs ([#1155](https://github.com/Heey-Global/verity/issues/1155)) ([d5fd602](https://github.com/Heey-Global/verity/commit/d5fd60207ab006c48ca87508360bed6c0931ac26))
* **sessions:** exclude dev-server events from unread badges ([7bc715b](https://github.com/Heey-Global/verity/commit/7bc715b5cbcebf81b346eac2f7ef7e5c3ded889e))

## [4.12.0](https://github.com/Heey-Global/verity/compare/v4.11.1...v4.12.0) (2026-10-05)


### Features

* **mobile:** show subscription plan and usage on provider settings ([#1142](https://github.com/Heey-Global/verity/issues/1142)) ([e3d2e0f](https://github.com/Heey-Global/verity/commit/e3d2e0f352dcb8c6cff031a8b3c8c83253f8b8cf))


### Bug Fixes

* **control:** permit bounded diagnostics across knowledge boundaries ([#1132](https://github.com/Heey-Global/verity/issues/1132)) ([fbf3a92](https://github.com/Heey-Global/verity/commit/fbf3a92bd572a236960175134a4e1c8fb61b6cc9))
* **deps:** update dependency @napi-rs/canvas to v1.0.10 ([#1135](https://github.com/Heey-Global/verity/issues/1135)) ([58a7580](https://github.com/Heey-Global/verity/commit/58a758028357f1a4d05029907bb432425d0d578a))
* **secrets:** unify scoped approvals and prevent redundant prompts ([#1139](https://github.com/Heey-Global/verity/issues/1139)) ([06e803e](https://github.com/Heey-Global/verity/commit/06e803e62394619f0054544d509c74b082fe4dce))

## [4.11.1](https://github.com/Heey-Global/verity/compare/v4.11.0...v4.11.1) (2026-10-04)


### Bug Fixes

* **preview:** enable local access through LAN and VPN interfaces ([#1124](https://github.com/Heey-Global/verity/issues/1124)) ([0539b70](https://github.com/Heey-Global/verity/commit/0539b705c3aeac16146f6cc82688f5572c28faba))

## [4.11.0](https://github.com/Heey-Global/verity/compare/v4.10.0...v4.11.0) (2026-10-04)


### Features

* **control:** add read-only diagnostic snapshots ([#1104](https://github.com/Heey-Global/verity/issues/1104)) ([1c44827](https://github.com/Heey-Global/verity/commit/1c4482752b8d0ef71a946a1a2be982311886ea3d))
* **matrix:** expose import failures to Control and room status ([#1112](https://github.com/Heey-Global/verity/issues/1112)) ([90db73c](https://github.com/Heey-Global/verity/commit/90db73cb77b94001b7a52190e1b44a5d6a936ee9))
* **mobile:** version staging OTA releases through Release Please PRs ([#1115](https://github.com/Heey-Global/verity/issues/1115)) ([80a15be](https://github.com/Heey-Global/verity/commit/80a15be8c3637af9efa9873f8774367647da0fcf))


### Bug Fixes

* **automation:** default schedules to the user's time zone ([#1117](https://github.com/Heey-Global/verity/issues/1117)) ([f9a6844](https://github.com/Heey-Global/verity/commit/f9a684430b83f6df2b3181815bbf62f2b0dafc03))
* **mobile:** show GitHub's pending merge test instead of a dead merge button ([#1105](https://github.com/Heey-Global/verity/issues/1105)) ([94600b1](https://github.com/Heey-Global/verity/commit/94600b1c8a15a35dff395fad8c92558a438dc09d))
* preserve read sessions across restarts and separate update channel settings ([#1111](https://github.com/Heey-Global/verity/issues/1111)) ([1a688a4](https://github.com/Heey-Global/verity/commit/1a688a495520f110e4c841b477bd6c8b55220f37))
* **preview:** migrate local gateway ingress during managed updates ([#1116](https://github.com/Heey-Global/verity/issues/1116)) ([b9b648a](https://github.com/Heey-Global/verity/commit/b9b648a263632749fcae8e6fe6365f867317b1fa))
* **server:** hide worktree recovery metadata from session output ([#1114](https://github.com/Heey-Global/verity/issues/1114)) ([21b702f](https://github.com/Heey-Global/verity/commit/21b702fde35c2478acf14b131722a0429613a223))

## [4.10.0](https://github.com/Heey-Global/verity/compare/v4.9.1...v4.10.0) (2026-10-04)


### Features

* **automations:** attach recurring automations to sessions ([#1097](https://github.com/Heey-Global/verity/issues/1097)) ([e1dc7eb](https://github.com/Heey-Global/verity/commit/e1dc7eb9b82d5ac39f0e0b1b8e6e9c643b9c0b76))


### Bug Fixes

* **mobile:** keep production promotion in TestFlight ([#1098](https://github.com/Heey-Global/verity/issues/1098)) ([a88ab65](https://github.com/Heey-Global/verity/commit/a88ab655297882db40e3110dee5ddd2286b0aa4a))
* **session:** recognize model-specific usage limit refusals ([#1099](https://github.com/Heey-Global/verity/issues/1099)) ([e3068db](https://github.com/Heey-Global/verity/commit/e3068dbee38b23be5c218e0b61c74b0163e58da4))

## [4.9.1](https://github.com/Heey-Global/verity/compare/v4.9.0...v4.9.1) (2026-10-04)


### Bug Fixes

* **preview:** allow local connector transport and clarify opening actions ([#1090](https://github.com/Heey-Global/verity/issues/1090)) ([a59dc7d](https://github.com/Heey-Global/verity/commit/a59dc7db4e420f479c5278ca548e0963eeb452e0))

## [4.9.0](https://github.com/Heey-Global/verity/compare/v4.8.0...v4.9.0) (2026-10-04)


### Features

* **connections:** unify account setup and project access ([#1063](https://github.com/Heey-Global/verity/issues/1063)) ([fe35252](https://github.com/Heey-Global/verity/commit/fe352520795139caf9ed0b88ec6a21b7f2127fe4))
* **drive:** add approved project file management actions ([#1078](https://github.com/Heey-Global/verity/issues/1078)) ([7f51dee](https://github.com/Heey-Global/verity/commit/7f51deeb81920ede3a82c0e4aac4ce66f02555c9))
* **explorer:** edit text files with recoverable version history ([#1061](https://github.com/Heey-Global/verity/issues/1061)) ([6e93566](https://github.com/Heey-Global/verity/commit/6e9356675b72f22d43c8c811ad8e401bce294792))
* **preview:** add local sharing and automatic listener discovery ([#1076](https://github.com/Heey-Global/verity/issues/1076)) ([4026bb2](https://github.com/Heey-Global/verity/commit/4026bb2af25ef0aa059011a007363df9d8708dda))
* **settings:** select server prereleases and Google app identities ([#1075](https://github.com/Heey-Global/verity/issues/1075)) ([7074d4f](https://github.com/Heey-Global/verity/commit/7074d4ff4798c05a97b4b692c89007841856743a))


### Bug Fixes

* **deps:** update dependency pg to v8.23.1 ([#1068](https://github.com/Heey-Global/verity/issues/1068)) ([edf0b66](https://github.com/Heey-Global/verity/commit/edf0b664b4a45d6dcd7ce7b55c3fe89387563c1a))
* **deps:** update dependency sanitize-html to v2.18.0 ([#1071](https://github.com/Heey-Global/verity/issues/1071)) ([ffb3a73](https://github.com/Heey-Global/verity/commit/ffb3a73e4957fb9018fbb53f0789e16ca1ec638b))
* **explorer:** retain ten snapshots per file ([#1074](https://github.com/Heey-Global/verity/issues/1074)) ([0616520](https://github.com/Heey-Global/verity/commit/0616520e12ceafabccca937c86b8a7c35c85bc73))
* **pr:** repair failures in background and share adaptive status polling ([#1084](https://github.com/Heey-Global/verity/issues/1084)) ([4334331](https://github.com/Heey-Global/verity/commit/4334331da2e33dcf6ecfb4ac58e700ab4a5ae619))
* **relay:** restart exited relays and increase memory headroom ([#1087](https://github.com/Heey-Global/verity/issues/1087)) ([7cf8571](https://github.com/Heey-Global/verity/commit/7cf8571205f0b7ab8b68ff97df1b889f1f1969fe))
* **release:** read staging identities from repository secrets ([#1079](https://github.com/Heey-Global/verity/issues/1079)) ([e9b770b](https://github.com/Heey-Global/verity/commit/e9b770b077a609f940ab4bfad1c1d59978f2248d))

## [4.8.0](https://github.com/Heey-Global/verity/compare/v4.7.0...v4.8.0) (2026-10-03)


### Features

* **explorer:** clarify file actions and support renaming ([#1049](https://github.com/Heey-Global/verity/issues/1049)) ([6bd57ed](https://github.com/Heey-Global/verity/commit/6bd57eda6681c21b856ad86b8f945042a98f2d3e))
* **server:** attribute backend latency and add optional CPU profiles ([#1041](https://github.com/Heey-Global/verity/issues/1041)) ([bfe1db4](https://github.com/Heey-Global/verity/commit/bfe1db450f6d120451d154443eccffd4adc730d4))


### Bug Fixes

* **broker:** accept larger bounded diagnostic argv policies ([#1048](https://github.com/Heey-Global/verity/issues/1048)) ([54bb9de](https://github.com/Heey-Global/verity/commit/54bb9de55017d51ba7f9dffe5e0b16b3e284b95f))
* **preview:** contain WebSocket errors and reject blocking FIFOs ([#1052](https://github.com/Heey-Global/verity/issues/1052)) ([5de160c](https://github.com/Heey-Global/verity/commit/5de160c0a5c9ca169b2a13fcbc67eb10907b2b6d))
* **uplink:** bound pending control message work ([#1056](https://github.com/Heey-Global/verity/issues/1056)) ([47847db](https://github.com/Heey-Global/verity/commit/47847dbedfcbd3e5ab4694726dfbcf3646defab6))

## [4.7.0](https://github.com/Heey-Global/verity/compare/v4.6.0...v4.7.0) (2026-10-03)


### Features

* **release:** add staging channels and production promotion ([#1035](https://github.com/Heey-Global/verity/issues/1035)) ([55a7aea](https://github.com/Heey-Global/verity/commit/55a7aea98f8e2bb3aedbf8d6b84a19c0692ce2de))


### Bug Fixes

* **server:** build project images from tracked files, not the whole clone ([#1039](https://github.com/Heey-Global/verity/issues/1039)) ([3b413b7](https://github.com/Heey-Global/verity/commit/3b413b749230a62a93870171b974f4dff43a715f))

## [4.6.0](https://github.com/Heey-Global/verity/compare/v4.5.0...v4.6.0) (2026-10-03)


### Features

* **preview:** enforce durable PIN lockout and show locked links ([#1006](https://github.com/Heey-Global/verity/issues/1006)) ([6281a4a](https://github.com/Heey-Global/verity/commit/6281a4a8ca8e729b5eb1ec55818c3910adaf9621))


### Bug Fixes

* **deps:** update dependency fast-xml-parser to v5.11.2 ([#1025](https://github.com/Heey-Global/verity/issues/1025)) ([f76b578](https://github.com/Heey-Global/verity/commit/f76b578035c618031708a9075b4d1fb3a621f36a))
* **installer:** preserve sudo terminal and filter Docker pairing addresses ([#1013](https://github.com/Heey-Global/verity/issues/1013)) ([6c7b118](https://github.com/Heey-Global/verity/commit/6c7b1184f0814a7d60cca549a4f3628917c76f8f))
* **preview:** enforce server-side session cookie expiry ([#1033](https://github.com/Heey-Global/verity/issues/1033)) ([2254409](https://github.com/Heey-Global/verity/commit/2254409b1d1262eb252544a5b8e1b30c0f41dc59))
* **preview:** reject cross-origin browser writes and websocket upgrades ([#1032](https://github.com/Heey-Global/verity/issues/1032)) ([a66073e](https://github.com/Heey-Global/verity/commit/a66073ef7705849019c48856156f568e8d348755))
* **security:** confine project builds and revoke device streams ([d28cb13](https://github.com/Heey-Global/verity/commit/d28cb13b0ed370e4090f7e4a17b77940e5174178))
* **security:** sign supporting release artifacts ([#1026](https://github.com/Heey-Global/verity/issues/1026)) ([33b3757](https://github.com/Heey-Global/verity/commit/33b3757a30e3abcbd5447ee01d6b11d6025303a0))
* **security:** verify server images before installation and updates ([#1018](https://github.com/Heey-Global/verity/issues/1018)) ([fdf09e0](https://github.com/Heey-Global/verity/commit/fdf09e0d32889d87417d8d46ea9dea5ce47c565a))
* **server:** serialize full session projection fallback reads ([#1016](https://github.com/Heey-Global/verity/issues/1016)) ([304bc21](https://github.com/Heey-Global/verity/commit/304bc21a8623ecb6d698192a59cdcd2ec56835a6))
* **session:** recover quick-action lists without closing tags ([#1011](https://github.com/Heey-Global/verity/issues/1011)) ([c3e5f9a](https://github.com/Heey-Global/verity/commit/c3e5f9a4d171b5571955b8c1c5369d4598bda5db))
* show local save only for project file changes ([#1017](https://github.com/Heey-Global/verity/issues/1017)) ([b77f133](https://github.com/Heey-Global/verity/commit/b77f133616fa290511edcecb9881180151592de3))

## [4.5.0](https://github.com/Heey-Global/verity/compare/v4.4.2...v4.5.0) (2026-10-02)


### Features

* **mobile:** report heartbeat liveness in the tunnel summary ([#999](https://github.com/Heey-Global/verity/issues/999)) ([91a4e16](https://github.com/Heey-Global/verity/commit/91a4e162e13a9c488ab160dd4ea0f7c82fe745d1))
* **preview:** use six-digit PINs for every share duration ([#1004](https://github.com/Heey-Global/verity/issues/1004)) ([49d1695](https://github.com/Heey-Global/verity/commit/49d1695b61882c3839ff73c5985285571f708d05))


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v1.5.1 ([#987](https://github.com/Heey-Global/verity/issues/987)) ([894f335](https://github.com/Heey-Global/verity/commit/894f335c13ad56c9543fd07d2e7cb08b09fa8633))
* **knowledge:** keep sessions usable after source deletion ([#998](https://github.com/Heey-Global/verity/issues/998)) ([33e3495](https://github.com/Heey-Global/verity/commit/33e34958815559bf2a9f408b1387f55df2d9edbe))
* **mobile:** replace a tunnel attachment that goes dead without a close ([#1001](https://github.com/Heey-Global/verity/issues/1001)) ([03a83bb](https://github.com/Heey-Global/verity/commit/03a83bb95195f073f88c3785abf76a492238860b))
* **server:** repair session worktree deletion and review sandbox ([#995](https://github.com/Heey-Global/verity/issues/995)) ([49ac280](https://github.com/Heey-Global/verity/commit/49ac280d55f85d892c8e41588366eba519a02012))
* **session:** present usage limits without crash diagnostics ([#1005](https://github.com/Heey-Global/verity/issues/1005)) ([2830dab](https://github.com/Heey-Global/verity/commit/2830dabfb05425236e2c989d0897b210ffdcd079))

## [4.4.2](https://github.com/Heey-Global/verity/compare/v4.4.1...v4.4.2) (2026-10-02)


### Bug Fixes

* **server:** skip unchanged installation project writes ([#993](https://github.com/Heey-Global/verity/issues/993)) ([360175f](https://github.com/Heey-Global/verity/commit/360175fd61133c5a636ceee322419585a24f05b9))

## [4.4.1](https://github.com/Heey-Global/verity/compare/v4.4.0...v4.4.1) (2026-10-02)


### Bug Fixes

* **remote-control:** send stream data towards the app in 8 KiB frames ([#980](https://github.com/Heey-Global/verity/issues/980)) ([25db259](https://github.com/Heey-Global/verity/commit/25db259f9125a903ac7bd356847d82858ab20a41))
* **server:** handle missing preview containers and diagnose slow reads ([#992](https://github.com/Heey-Global/verity/issues/992)) ([6d0c313](https://github.com/Heey-Global/verity/commit/6d0c31376c4475a5fde1f17041830ad48a8bbbb8))

## [4.4.0](https://github.com/Heey-Global/verity/compare/v4.3.1...v4.4.0) (2026-10-01)


### Features

* **remote-control:** show Core's side of each tunnel stream in the app ([#978](https://github.com/Heey-Global/verity/issues/978)) ([b83532a](https://github.com/Heey-Global/verity/commit/b83532a64bf5b56d01fa7aa6eea40c3918eb9dee))

## [4.3.1](https://github.com/Heey-Global/verity/compare/v4.3.0...v4.3.1) (2026-10-01)


### Bug Fixes

* **previews:** accept public SSH volume subpaths ([#976](https://github.com/Heey-Global/verity/issues/976)) ([a1105f4](https://github.com/Heey-Global/verity/commit/a1105f48c96473fcf5421de15c1f8317a474e555))

## [4.3.0](https://github.com/Heey-Global/verity/compare/v4.2.0...v4.3.0) (2026-10-01)


### Features

* **remote-control:** show Core tunnel streams in mobile diagnostics ([#970](https://github.com/Heey-Global/verity/issues/970)) ([dcb210c](https://github.com/Heey-Global/verity/commit/dcb210cebda6ebe974f7db00b2018c14238fb0a2))


### Performance Improvements

* **mobile:** shorten session and settings loading paths ([#969](https://github.com/Heey-Global/verity/issues/969)) ([1447db8](https://github.com/Heey-Global/verity/commit/1447db8cd77819406a61592ea2f502f8064272e0))
* reuse pinned HTTP connections and cache event projections ([#975](https://github.com/Heey-Global/verity/issues/975)) ([aba7a34](https://github.com/Heey-Global/verity/commit/aba7a342800bae353675d05a51963aac38f8a79c))

## [4.2.0](https://github.com/Heey-Global/verity/compare/v4.1.1...v4.2.0) (2026-10-01)


### Features

* **google:** add session Calendar and Contacts with incremental consent ([#956](https://github.com/Heey-Global/verity/issues/956)) ([55bfcd6](https://github.com/Heey-Global/verity/commit/55bfcd626fbef940a07c93a3660cfae9c26939d9))
* **mobile:** redesign live meeting screen ([#951](https://github.com/Heey-Global/verity/issues/951)) ([999772f](https://github.com/Heey-Global/verity/commit/999772fedadca11579583186f400e2d12e34fab7))

## [4.1.1](https://github.com/Heey-Global/verity/compare/v4.1.0...v4.1.1) (2026-10-01)


### Bug Fixes

* **previews:** share standard mount contracts and tolerate gateway metadata ([#954](https://github.com/Heey-Global/verity/issues/954)) ([5c78442](https://github.com/Heey-Global/verity/commit/5c784427d82b8f764e8a4aede27bb44f7e19baf3))
* report a server update the Updater accepted instead of a failed start ([#947](https://github.com/Heey-Global/verity/issues/947)) ([6c830db](https://github.com/Heey-Global/verity/commit/6c830db7a6852a9a15baa4f9d9d0a296c1c91b08))

## [4.1.0](https://github.com/Heey-Global/verity/compare/v4.0.1...v4.1.0) (2026-10-01)


### Features

* **preview:** accept PIN from share URL query ([#944](https://github.com/Heey-Global/verity/issues/944)) ([2f9539d](https://github.com/Heey-Global/verity/commit/2f9539dc3d2e79249d43ec6ad9361298c0ddd279))


### Bug Fixes

* **deps:** update dependency sharp to v0.35.5 ([#942](https://github.com/Heey-Global/verity/issues/942)) ([6957589](https://github.com/Heey-Global/verity/commit/6957589b7b211401ea42ff579c4da81338820d32))
* **release:** keep mobile fixtures out of server releases ([#939](https://github.com/Heey-Global/verity/issues/939)) ([c90a278](https://github.com/Heey-Global/verity/commit/c90a2789ee338ece2d59636f15c5106df720a2c5))

## [4.0.1](https://github.com/Heey-Global/verity/compare/v4.0.0...v4.0.1) (2026-09-30)


### Bug Fixes

* **mobile:** adopt scene lifecycle to prevent iOS 27 launch crash ([#936](https://github.com/Heey-Global/verity/issues/936)) ([add0d0b](https://github.com/Heey-Global/verity/commit/add0d0b3b8632d20459b4bde5eba7656888866a8))

## [4.0.0](https://github.com/Heey-Global/verity/compare/v3.0.0...v4.0.0) (2026-09-30)


### ⚠ BREAKING CHANGES

* **mobile:** require iOS 27 for background inference ([#930](https://github.com/Heey-Global/verity/issues/930))

### Features

* **preview:** share session dev servers over Uplink ([#934](https://github.com/Heey-Global/verity/issues/934)) ([bdaeda2](https://github.com/Heey-Global/verity/commit/bdaeda2cad3a2767caf5935f90dba6891e1aa169))
* **session:** record structured ACP diagnostics for control plane ([#933](https://github.com/Heey-Global/verity/issues/933)) ([bc52cc4](https://github.com/Heey-Global/verity/commit/bc52cc47c9505f90dcae6156bc699285801ca156))


### Bug Fixes

* **mobile:** recover Remote Control over Uplink without VPN ([#931](https://github.com/Heey-Global/verity/issues/931)) ([f03c7c8](https://github.com/Heey-Global/verity/commit/f03c7c8a045acbecd00fa6055a4d5d8ed0cbcd4b))
* **mobile:** require iOS 27 for background inference ([#930](https://github.com/Heey-Global/verity/issues/930)) ([85c38ad](https://github.com/Heey-Global/verity/commit/85c38ad31c136c929446931eed76b2aebd0c01a4))

## [3.0.0](https://github.com/Heey-Global/verity/compare/v2.19.0...v3.0.0) (2026-09-30)


### ⚠ BREAKING CHANGES

* **tasks:** Remove GET /issues and /tasks routes and the mobile task API.

### Features

* **knowledge:** organize sources and approve shared publication ([#921](https://github.com/Heey-Global/verity/issues/921)) ([6d54422](https://github.com/Heey-Global/verity/commit/6d544226b3a011bfc5b932c99c10c70e08bdd5c3))
* **meeting:** add live speakers and in-screen answers ([#920](https://github.com/Heey-Global/verity/issues/920)) ([b88a606](https://github.com/Heey-Global/verity/commit/b88a60694407502a858bd74041d805c660a11cf1))
* **mobile:** print and share previewed files as PDF ([#925](https://github.com/Heey-Global/verity/issues/925)) ([3b0738d](https://github.com/Heey-Global/verity/commit/3b0738da6b694f605404945364a0e52f26db3285))
* **models:** add Codex Sol 6.1 and move Haiku to more models ([#918](https://github.com/Heey-Global/verity/issues/918)) ([e194ac3](https://github.com/Heey-Global/verity/commit/e194ac3734b49bd34ad6dc53003353a06d090073))


### Bug Fixes

* **deps:** update dependency ws to v8.22.0 ([#915](https://github.com/Heey-Global/verity/issues/915)) ([bd93af8](https://github.com/Heey-Global/verity/commit/bd93af8096d7ba058cb67a167fbad6ab22fb5d55))
* **session:** render Claude quick-action lists as choices ([#927](https://github.com/Heey-Global/verity/issues/927)) ([ce06f99](https://github.com/Heey-Global/verity/commit/ce06f99a987b43934465e0d523bc520d71e21016))


### Code Refactoring

* **tasks:** remove retired issues and plan board ([#922](https://github.com/Heey-Global/verity/issues/922)) ([663e4c5](https://github.com/Heey-Global/verity/commit/663e4c593ba03bc99884159362a1144ef8f26e8f))

## [2.19.0](https://github.com/Heey-Global/verity/compare/v2.18.0...v2.19.0) (2026-09-29)


### Features

* **meeting:** classify spoken requests and preserve note drafts ([#914](https://github.com/Heey-Global/verity/issues/914)) ([7d0446d](https://github.com/Heey-Global/verity/commit/7d0446da86ecf846ec9eb0a00961a49dcf14faeb))
* **preview:** add branded expired and unavailable pages ([#909](https://github.com/Heey-Global/verity/issues/909)) ([2fe1be7](https://github.com/Heey-Global/verity/commit/2fe1be7e409084917962a6b923583a83be55788b))
* **preview:** offer shares up to 30 days ([#912](https://github.com/Heey-Global/verity/issues/912)) ([bbe0ac5](https://github.com/Heey-Global/verity/commit/bbe0ac596a2ec3d74255294a76dc596441d86769))
* **preview:** save and share PINs across devices ([#905](https://github.com/Heey-Global/verity/issues/905)) ([209b276](https://github.com/Heey-Global/verity/commit/209b2762f8adaccf7f9e634723f7ba91f47bec3b))


### Bug Fixes

* **preview:** schedule expiry beyond Node timer limit ([#911](https://github.com/Heey-Global/verity/issues/911)) ([9a47096](https://github.com/Heey-Global/verity/commit/9a4709620fe65daf11cf7c65a7e70419c778602f))
* **preview:** simplify share status page copy ([#913](https://github.com/Heey-Global/verity/issues/913)) ([9237bd8](https://github.com/Heey-Global/verity/commit/9237bd86fcf2aac7a1d3169c0b8ab3c14e8ee295))
* **remote-control:** preserve native TLS causes and test production tunnel ([#904](https://github.com/Heey-Global/verity/issues/904)) ([443b6b8](https://github.com/Heey-Global/verity/commit/443b6b891e21c9c9b8daaf86e4d1a0e5aa9b1f77))

## [2.18.0](https://github.com/Heey-Global/verity/compare/v2.17.0...v2.18.0) (2026-09-29)


### Features

* **meeting:** analyze live transcripts for shared insights ([#894](https://github.com/Heey-Global/verity/issues/894)) ([bb10291](https://github.com/Heey-Global/verity/commit/bb102914f6176a27912f7a5537b0c5ee626d1294))
* **meeting:** compare live claims with project knowledge ([#900](https://github.com/Heey-Global/verity/issues/900)) ([08bbc2a](https://github.com/Heey-Global/verity/commit/08bbc2a475647fd33fcbd9deaddc3ad2eabf3878))
* **models:** add Claude Sonnet 5.5 ([#892](https://github.com/Heey-Global/verity/issues/892)) ([86d1246](https://github.com/Heey-Global/verity/commit/86d1246c9a036704099756250e41860e27fdbd1d))
* **preview:** brand public preview pages ([#902](https://github.com/Heey-Global/verity/issues/902)) ([b1ab656](https://github.com/Heey-Global/verity/commit/b1ab6561d171c7af0549e20335bad140e57f2010))


### Bug Fixes

* **preview:** serve session files and style public pages ([#896](https://github.com/Heey-Global/verity/issues/896)) ([a530286](https://github.com/Heey-Global/verity/commit/a530286e3b5408b2e0d6cbcc6205f9073a1ea798))
* **remote-control:** trace tunnel bytes and TLS probe progress ([#895](https://github.com/Heey-Global/verity/issues/895)) ([6ae6b8e](https://github.com/Heey-Global/verity/commit/6ae6b8ebfc8f9fc26893256fd80ea554cd076c43))

## [2.17.0](https://github.com/Heey-Global/verity/compare/v2.16.1...v2.17.0) (2026-09-29)


### Features

* **meeting:** sync live transcripts and notes across devices ([#888](https://github.com/Heey-Global/verity/issues/888)) ([3465ba7](https://github.com/Heey-Global/verity/commit/3465ba7ab3e3ad03730de1c519eeae1c2ce35c6f))


### Bug Fixes

* **preview:** trace Uplink share creation lifecycle ([#883](https://github.com/Heey-Global/verity/issues/883)) ([a70909c](https://github.com/Heey-Global/verity/commit/a70909c5a3729e410b1d5cad2eef82c5c6ffbd86))
* **release:** reconcile unpublished releases on every run and sweep for missed pushes ([#877](https://github.com/Heey-Global/verity/issues/877)) ([4a71b37](https://github.com/Heey-Global/verity/commit/4a71b371b8a5a983949c44d53ee9c972bebd569f))

## [2.16.1](https://github.com/Heey-Global/verity/compare/v2.16.0...v2.16.1) (2026-09-28)


### Bug Fixes

* **uplink:** unlock mobile credentials before remote startup ([#874](https://github.com/Heey-Global/verity/issues/874)) ([abcbfce](https://github.com/Heey-Global/verity/commit/abcbfce2682572df66a75c07375e9a7e511a0285))

## [2.16.0](https://github.com/Heey-Global/verity/compare/v2.15.0...v2.16.0) (2026-09-28)


### Features

* **mobile:** add iPad microphone shortcut ([#863](https://github.com/Heey-Global/verity/issues/863)) ([6a9f835](https://github.com/Heey-Global/verity/commit/6a9f835be4c9cc617a79440ceefe9cfcc714dcfe))
* **mobile:** add local live meeting capture with Nemotron ([#868](https://github.com/Heey-Global/verity/issues/868)) ([552764b](https://github.com/Heey-Global/verity/commit/552764b6ee199a9de7482108f356bd56b6256ac5))


### Bug Fixes

* **preview:** allow share creation beyond gateway timeout ([#869](https://github.com/Heey-Global/verity/issues/869)) ([669eb71](https://github.com/Heey-Global/verity/commit/669eb71d9c8145692661dbc6bf810d825244f8d5))
* **runner:** let worktree recovery restore Runner traverse and name refused spawn paths ([#873](https://github.com/Heey-Global/verity/issues/873)) ([3e7f9b7](https://github.com/Heey-Global/verity/commit/3e7f9b7d2e63fff7194fccb36d404cb0c7e337d0))

## [2.15.0](https://github.com/Heey-Global/verity/compare/v2.14.2...v2.15.0) (2026-09-28)


### Features

* **uplink:** add connection diagnostics to public preview settings ([#865](https://github.com/Heey-Global/verity/issues/865)) ([701b1d9](https://github.com/Heey-Global/verity/commit/701b1d9c0887f2589531ec6391530c62f11cfef2))

## [2.14.2](https://github.com/Heey-Global/verity/compare/v2.14.1...v2.14.2) (2026-09-28)


### Bug Fixes

* **mobile:** prepare native 1.40.0 after failed build ([#854](https://github.com/Heey-Global/verity/issues/854)) ([95dfb18](https://github.com/Heey-Global/verity/commit/95dfb181e038499bad2032f8604ddd9f33005a47))
* **release:** route native supersession as source change ([#856](https://github.com/Heey-Global/verity/issues/856)) ([44b38a5](https://github.com/Heey-Global/verity/commit/44b38a5fa489ac3218e6630c368680f82d194a33))
* **remote-control:** clarify mobile failures and trace connection stages ([#855](https://github.com/Heey-Global/verity/issues/855)) ([a6371e3](https://github.com/Heey-Global/verity/commit/a6371e31d9b1a0d544572398516a84e4f5a24bb9))
* **session:** externalize oversized ACP image updates ([#858](https://github.com/Heey-Global/verity/issues/858)) ([fd3609e](https://github.com/Heey-Global/verity/commit/fd3609e2252d7e6f9d6537e01afe45b276d75e97))

## [2.14.1](https://github.com/Heey-Global/verity/compare/v2.14.0...v2.14.1) (2026-09-28)


### Bug Fixes

* **remote-control:** stop dropping idle and long-lived sessions ([#849](https://github.com/Heey-Global/verity/issues/849)) ([1883b3a](https://github.com/Heey-Global/verity/commit/1883b3a0af37b615e898906f4147882602202f41))

## [2.14.0](https://github.com/Heey-Global/verity/compare/v2.13.3...v2.14.0) (2026-09-28)


### Features

* **mobile:** add live STT engine test screen ([#840](https://github.com/Heey-Global/verity/issues/840)) ([66e4954](https://github.com/Heey-Global/verity/commit/66e495472274729fdeb678c0785f099d6b1ce809))
* **preview:** share static session worktrees via Uplink ([#848](https://github.com/Heey-Global/verity/issues/848)) ([c46928f](https://github.com/Heey-Global/verity/commit/c46928f49085fec88dd35e5e20139b85872911d9))

## [2.13.3](https://github.com/Heey-Global/verity/compare/v2.13.2...v2.13.3) (2026-09-28)


### Bug Fixes

* **mobile:** avoid reset after remote stream completion ([#843](https://github.com/Heey-Global/verity/issues/843)) ([213085e](https://github.com/Heey-Global/verity/commit/213085ef169620be0c26457014f540030980ee68))
* **server:** allow standard mounts in public previews ([#842](https://github.com/Heey-Global/verity/issues/842)) ([3af16a9](https://github.com/Heey-Global/verity/commit/3af16a9fee80db187f073b058055a32a89ea4a6c))

## [2.13.2](https://github.com/Heey-Global/verity/compare/v2.13.1...v2.13.2) (2026-09-28)


### Bug Fixes

* **server:** tolerate reset after remote stream completion ([#839](https://github.com/Heey-Global/verity/issues/839)) ([e4370c3](https://github.com/Heey-Global/verity/commit/e4370c397efc1598d64622d533d135dfb2e46833))

## [2.13.1](https://github.com/Heey-Global/verity/compare/v2.13.0...v2.13.1) (2026-09-28)


### Bug Fixes

* **server:** retain remote data socket after peer stream reset ([#836](https://github.com/Heey-Global/verity/issues/836)) ([6e40d06](https://github.com/Heey-Global/verity/commit/6e40d06539951be4c83c33ee4870fe2bb97f679c))

## [2.13.0](https://github.com/Heey-Global/verity/compare/v2.12.0...v2.13.0) (2026-09-27)


### Features

* **slides:** insert images from session worktree ([#829](https://github.com/Heey-Global/verity/issues/829)) ([4d5c457](https://github.com/Heey-Global/verity/commit/4d5c457099b18349df3c4d75bff6b80965c7d768))

## [2.12.0](https://github.com/Heey-Global/verity/compare/v2.11.0...v2.12.0) (2026-09-27)


### Features

* **mobile:** connect paired devices through Uplink remote control ([#821](https://github.com/Heey-Global/verity/issues/821)) ([aa14320](https://github.com/Heey-Global/verity/commit/aa143201dd9338caa3238aba615fa572ced8a29f))

## [2.11.0](https://github.com/Heey-Global/verity/compare/v2.10.0...v2.11.0) (2026-09-27)


### Features

* **workspace:** allow all Docs and Sheets updates ([#817](https://github.com/Heey-Global/verity/issues/817)) ([4f1d7c2](https://github.com/Heey-Global/verity/commit/4f1d7c220ce30170e34c92270ac705fa7f017553))

## [2.10.0](https://github.com/Heey-Global/verity/compare/v2.9.1...v2.10.0) (2026-09-27)


### Features

* **server:** offer remote control through paired TLS by default ([#816](https://github.com/Heey-Global/verity/issues/816)) ([8ac307c](https://github.com/Heey-Global/verity/commit/8ac307c6d67ecc870c98b84d73c512fda7c7d781))
* **server:** opt in to Uplink remote control through TLS gateway ([#814](https://github.com/Heey-Global/verity/issues/814)) ([cae3afb](https://github.com/Heey-Global/verity/commit/cae3afb853b5619cbdc4a4d0104e16038df133d8))


### Bug Fixes

* **gmail:** remove unchanged draft after approved send ([#808](https://github.com/Heey-Global/verity/issues/808)) ([5a0f2a2](https://github.com/Heey-Global/verity/commit/5a0f2a29469cf7654611f861319729abdf34d1a0))
* **knowledge:** retire managed-library operations from verity_knowledge ([#813](https://github.com/Heey-Global/verity/issues/813)) ([29e62c2](https://github.com/Heey-Global/verity/commit/29e62c2b87d8642e2109258aed32c47605deda9a))
* **server:** stop certifying failed node_modules installs and bound the lock wait ([#809](https://github.com/Heey-Global/verity/issues/809)) ([72f4785](https://github.com/Heey-Global/verity/commit/72f4785a3a2d4e912f21a28cb2b5c92ccb288db7))

## [2.9.1](https://github.com/Heey-Global/verity/compare/v2.9.0...v2.9.1) (2026-09-27)


### Bug Fixes

* **server:** stop racing the node_modules install against postCreateCommand ([#804](https://github.com/Heey-Global/verity/issues/804)) ([cb9e9d4](https://github.com/Heey-Global/verity/commit/cb9e9d4a7d34db63c3d1742d76d13700e76649bb))

## [2.9.0](https://github.com/Heey-Global/verity/compare/v2.8.0...v2.9.0) (2026-09-26)


### Features

* **server:** add bounded remote control connector for existing TLS ingress ([#792](https://github.com/Heey-Global/verity/issues/792)) ([8e5c2a2](https://github.com/Heey-Global/verity/commit/8e5c2a2560c6ffaabd70b8aaa5349eac90f77247))
* **server:** negotiate remote control admission safely ([#786](https://github.com/Heey-Global/verity/issues/786)) ([46c3865](https://github.com/Heey-Global/verity/commit/46c386562d4a02561464576390666c207d952a43))
* **server:** reserve remote connector before session acceptance ([#790](https://github.com/Heey-Global/verity/issues/790)) ([0b3bccd](https://github.com/Heey-Global/verity/commit/0b3bccd94e4bcc3f963a3a315586b10b8aeb1c98))
* **server:** wire opt-in remote connector into Uplink control ([#793](https://github.com/Heey-Global/verity/issues/793)) ([69343eb](https://github.com/Heey-Global/verity/commit/69343ebf1abd755429f6748b32bea65b46acde15))


### Bug Fixes

* **session-links:** keep message approvals until decided ([#796](https://github.com/Heey-Global/verity/issues/796)) ([b1a2519](https://github.com/Heey-Global/verity/commit/b1a2519c80750590abddf86083ee5c4e55332488))

## [2.8.0](https://github.com/Heey-Global/verity/compare/v2.7.2...v2.8.0) (2026-09-26)


### Features

* **matrix:** extract text from chat images with the default model ([#784](https://github.com/Heey-Global/verity/issues/784)) ([99294e1](https://github.com/Heey-Global/verity/commit/99294e106cbbda83142a60522c9b8d483c98cc81))


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v1.5.0 ([#776](https://github.com/Heey-Global/verity/issues/776)) ([517d881](https://github.com/Heey-Global/verity/commit/517d8813dabd74376af013be953eb53345d49287))
* **deps:** update rust crate base64 to v0.23.1 ([#777](https://github.com/Heey-Global/verity/issues/777)) ([2b6d5b4](https://github.com/Heey-Global/verity/commit/2b6d5b46072b1e129c102872ac2bcdabfa3cf086))
* **deps:** update rust crate sha2 to 0.11 ([#778](https://github.com/Heey-Global/verity/issues/778)) ([a260a55](https://github.com/Heey-Global/verity/commit/a260a55faaeb73516f38f798097a39fcdfca7b27))

## [2.7.2](https://github.com/Heey-Global/verity/compare/v2.7.1...v2.7.2) (2026-09-26)


### Bug Fixes

* **matrix:** allow connector attachment requests through auth gate ([#779](https://github.com/Heey-Global/verity/issues/779)) ([08b0671](https://github.com/Heey-Global/verity/commit/08b0671602d3b991cc668e058c4f018aa73d4513))

## [2.7.1](https://github.com/Heey-Global/verity/compare/v2.7.0...v2.7.1) (2026-09-25)


### Bug Fixes

* **server:** advertise union gateway tools as flat object schemas ([#767](https://github.com/Heey-Global/verity/issues/767)) ([d671425](https://github.com/Heey-Global/verity/commit/d67142573559eb49569a352540cc02b9aaa9c1fe))

## [2.7.0](https://github.com/Heey-Global/verity/compare/v2.6.0...v2.7.0) (2026-09-25)


### Features

* **matrix:** import chat attachments into project knowledge ([#765](https://github.com/Heey-Global/verity/issues/765)) ([792ebd3](https://github.com/Heey-Global/verity/commit/792ebd37248b50c3cd7a2ae3f995bb592ec052bc))
* **server:** assign ownership to HTTP MCP connections ([#761](https://github.com/Heey-Global/verity/issues/761)) ([e252789](https://github.com/Heey-Global/verity/commit/e25278994167bd77168a3e7e531e2057a2f552ad))
* **server:** scope project overview to local memberships ([#762](https://github.com/Heey-Global/verity/issues/762)) ([ff4ecf7](https://github.com/Heey-Global/verity/commit/ff4ecf75166e6551abb49b1fe53b1062948a6e70))

## [2.6.0](https://github.com/Heey-Global/verity/compare/v2.5.1...v2.6.0) (2026-09-25)


### Features

* **store:** seed local users and project memberships ([#755](https://github.com/Heey-Global/verity/issues/755)) ([c2036fd](https://github.com/Heey-Global/verity/commit/c2036fd1ff14ec33030e12d23775745982723ad8))


### Bug Fixes

* **matrix:** discover auto-accepted rooms without leaving them ([#759](https://github.com/Heey-Global/verity/issues/759)) ([65ae4d4](https://github.com/Heey-Global/verity/commit/65ae4d4d0a1448c3cd3a83b2d9805c87456a90b7))
* **store:** reset users between shared test databases ([#760](https://github.com/Heey-Global/verity/issues/760)) ([82ce6b6](https://github.com/Heey-Global/verity/commit/82ce6b68737d40989584bc01350c16e0a8861a02))

## [2.5.1](https://github.com/Heey-Global/verity/compare/v2.5.0...v2.5.1) (2026-09-25)


### Bug Fixes

* **sandbox:** close the Claude CLI's cross-session inbox ([#751](https://github.com/Heey-Global/verity/issues/751)) ([6126371](https://github.com/Heey-Global/verity/commit/61263718be50300c357319e76a12545672ece364))
* **server:** let sessions in sleeping projects be linked and messaged ([#750](https://github.com/Heey-Global/verity/issues/750)) ([a780078](https://github.com/Heey-Global/verity/commit/a78007897cf9e58f151a980f31c10ce39094739c))

## [2.5.0](https://github.com/Heey-Global/verity/compare/v2.4.1...v2.5.0) (2026-09-25)


### Features

* **integrations:** manage Matrix connector after account setup ([#734](https://github.com/Heey-Global/verity/issues/734)) ([b900c70](https://github.com/Heey-Global/verity/commit/b900c70be434d771698a45ed8d398757a7d82221))
* **sessions:** link agents across projects ([#736](https://github.com/Heey-Global/verity/issues/736)) ([70f9184](https://github.com/Heey-Global/verity/commit/70f9184c48f7515fa982154c996213f960d0102e))

## [2.4.1](https://github.com/Heey-Global/verity/compare/v2.4.0...v2.4.1) (2026-09-25)


### Bug Fixes

* **mobile:** open project settings directly ([#731](https://github.com/Heey-Global/verity/issues/731)) ([7168c69](https://github.com/Heey-Global/verity/commit/7168c69294e45d9cd087a1bc659286423f4f6fc4))
* **sessions:** exclude worktree metadata from moves ([#726](https://github.com/Heey-Global/verity/issues/726)) ([c5ffe27](https://github.com/Heey-Global/verity/commit/c5ffe271681d26e16e802247ddf7b8a3c0d07403))

## [2.4.0](https://github.com/Heey-Global/verity/compare/v2.3.0...v2.4.0) (2026-09-25)


### Features

* **sessions:** move sessions between local projects ([#708](https://github.com/Heey-Global/verity/issues/708)) ([e16056b](https://github.com/Heey-Global/verity/commit/e16056b251ddcccd87fca58f82dcbf9f9cd71756))


### Bug Fixes

* **integrations:** configure Matrix account in Verity settings ([#714](https://github.com/Heey-Global/verity/issues/714)) ([c89df9d](https://github.com/Heey-Global/verity/commit/c89df9d345be0a5a4eb98a78b376642e92e91f0d))
* **mobile:** move Matrix settings under Connected services ([#723](https://github.com/Heey-Global/verity/issues/723)) ([992d172](https://github.com/Heey-Global/verity/commit/992d1726ea1f4512ed94dd2fb0e7babd138e56e5))
* **release:** discover pending merges without the search index ([#720](https://github.com/Heey-Global/verity/issues/720)) ([97a4e43](https://github.com/Heey-Global/verity/commit/97a4e439d5bc7ad2b28a32a8e8643b3339ddeaaa))

## [2.3.0](https://github.com/Heey-Global/verity/compare/v2.2.0...v2.3.0) (2026-09-24)


### Features

* **integrations:** import Matrix chats into project knowledge ([#703](https://github.com/Heey-Global/verity/issues/703)) ([974d14b](https://github.com/Heey-Global/verity/commit/974d14bcc6491312c4584e5d352235f12f8cfab4))
* **knowledge:** preserve reusable insights proactively ([#705](https://github.com/Heey-Global/verity/issues/705)) ([f2e4779](https://github.com/Heey-Global/verity/commit/f2e4779ad17c1476f1f6f1a2e3f4b8d8cdf026b0))


### Bug Fixes

* **sandbox:** isolate approved scripts under gVisor ([#702](https://github.com/Heey-Global/verity/issues/702)) ([965ef61](https://github.com/Heey-Global/verity/commit/965ef61000049694b0e3d6198026125ceddc73dc))

## [2.2.0](https://github.com/Heey-Global/verity/compare/v2.1.2...v2.2.0) (2026-09-24)


### Features

* **drive:** browse shared drives ([#688](https://github.com/Heey-Global/verity/issues/688)) ([8b270d6](https://github.com/Heey-Global/verity/commit/8b270d60860c3723ab04cdb6cd9b5b55006b8f8b))
* **gmail:** require approval before sending drafts ([#692](https://github.com/Heey-Global/verity/issues/692)) ([24481ab](https://github.com/Heey-Global/verity/commit/24481ab2491c1a198a9c2bc2d68b7f61cb234b92))


### Bug Fixes

* **mobile:** bound OTA release metadata ([#696](https://github.com/Heey-Global/verity/issues/696)) ([bffc526](https://github.com/Heey-Global/verity/commit/bffc526b83ba2ef0f258eb1539e473f116ccd688))
* **models:** remove Claude Opus 5 from the model picker ([#690](https://github.com/Heey-Global/verity/issues/690)) ([9e3fdf5](https://github.com/Heey-Global/verity/commit/9e3fdf50601d74c161ccc755363a4881d17c99f1))
* **relay:** retry automatic DNS port collisions ([#691](https://github.com/Heey-Global/verity/issues/691)) ([037be56](https://github.com/Heey-Global/verity/commit/037be568e64a49c68b572d60dd57ce162f8b6918))
* **release:** bound lifecycle release metadata ([#694](https://github.com/Heey-Global/verity/issues/694)) ([6e127a2](https://github.com/Heey-Global/verity/commit/6e127a231f3e99cff72c5153ab757c86b5cf4337))
* **release:** ignore obsolete mobile drafts ([#698](https://github.com/Heey-Global/verity/issues/698)) ([d1de610](https://github.com/Heey-Global/verity/commit/d1de61016df9b7de99c9cdc08b5b888fb6284e14))
* **server:** avoid duplicate dependency volume mounts ([#687](https://github.com/Heey-Global/verity/issues/687)) ([4cfe3c9](https://github.com/Heey-Global/verity/commit/4cfe3c96620e10b74f693ded336a08c0deb81c9a))
* **server:** confirm pull request merge after lost response ([#697](https://github.com/Heey-Global/verity/issues/697)) ([1dacbaf](https://github.com/Heey-Global/verity/commit/1dacbaf98906a45a7be915b558b9bc71eea6707a))
* **server:** stop reporting an unrecorded sandbox toolkit as possible drift ([#686](https://github.com/Heey-Global/verity/issues/686)) ([9a7f8de](https://github.com/Heey-Global/verity/commit/9a7f8de44a0e24ad85fa59b7d909c95de8a6bec3))

## [2.1.2](https://github.com/Heey-Global/verity/compare/v2.1.1...v2.1.2) (2026-09-24)


### Bug Fixes

* **server:** validate public preview artifacts ([#673](https://github.com/Heey-Global/verity/issues/673)) ([3f15f06](https://github.com/Heey-Global/verity/commit/3f15f06e63ef82d82d6c1b5687343cc626de3840))
* **session:** retain MCP when ACP capability is omitted ([#681](https://github.com/Heey-Global/verity/issues/681)) ([d398eee](https://github.com/Heey-Global/verity/commit/d398eeefa379fb676b04d2bf37c303de9925a672))
* **session:** settle turns stuck running after their sandbox dies ([#674](https://github.com/Heey-Global/verity/issues/674)) ([6a80102](https://github.com/Heey-Global/verity/commit/6a8010293c698ad54529ef15c662662cb0cc360a))


### Performance Improvements

* **sandbox:** cache Node dependencies outside the gVisor shared mount ([#682](https://github.com/Heey-Global/verity/issues/682)) ([e18eec3](https://github.com/Heey-Global/verity/commit/e18eec31472e4dc5aac6ab2b8d82f3b37ccb8791))

## [2.1.1](https://github.com/Heey-Global/verity/compare/v2.1.0...v2.1.1) (2026-09-24)


### Bug Fixes

* **models:** expose GPT-6 Sol and Luna ([#676](https://github.com/Heey-Global/verity/issues/676)) ([90ad41b](https://github.com/Heey-Global/verity/commit/90ad41b9efde003d17d0080d9b465f2053c9f70f))
* **slides:** support uploaded and remote images ([#677](https://github.com/Heey-Global/verity/issues/677)) ([43299ba](https://github.com/Heey-Global/verity/commit/43299ba1c4049cb85c6df35d41acda38db03b632))

## [2.1.0](https://github.com/Heey-Global/verity/compare/v2.0.0...v2.1.0) (2026-09-24)


### Features

* **drive:** connect project folders ([#669](https://github.com/Heey-Global/verity/issues/669)) ([2fe210e](https://github.com/Heey-Global/verity/commit/2fe210e63e42c4fffd36ba9628cd92b1f036b7a8))
* **gmail:** add session reading and drafts ([#670](https://github.com/Heey-Global/verity/issues/670)) ([37f2e61](https://github.com/Heey-Global/verity/commit/37f2e6118859f75afee17f0d55f0ba45ab0072e1))


### Bug Fixes

* **sandbox:** size gVisor project sandboxes for their real load ([#675](https://github.com/Heey-Global/verity/issues/675)) ([c6b9965](https://github.com/Heey-Global/verity/commit/c6b9965e0ff94dfff4d5d0d6298b14e9b74bf21f))

## [2.0.0](https://github.com/Heey-Global/verity/compare/v1.5.4...v2.0.0) (2026-09-23)


### ⚠ BREAKING CHANGES

* **sandbox:** the verity-sandbox-toolkit Feature no longer accepts `installPi` / `piVersion`, and images built from it carry no `pi` binary.

### Features

* **models:** add Claude Opus 5.5 ([#667](https://github.com/Heey-Global/verity/issues/667)) ([73b4df4](https://github.com/Heey-Global/verity/commit/73b4df4e07675c5e105ed97ed989c01b2a0426b7))


### Miscellaneous Chores

* **sandbox:** drop the pi coding agent ([#666](https://github.com/Heey-Global/verity/issues/666)) ([20ed9d2](https://github.com/Heey-Global/verity/commit/20ed9d2b2d20e40b81bb05dd89fba9f8eb026547))

## [1.5.4](https://github.com/Heey-Global/verity/compare/v1.5.3...v1.5.4) (2026-09-23)


### Bug Fixes

* **relay:** answer DNS for gVisor project sandboxes through the relay ([#664](https://github.com/Heey-Global/verity/issues/664)) ([451c4f6](https://github.com/Heey-Global/verity/commit/451c4f6499043dbbc32dccd754c0ba24142c0245))

## [1.5.3](https://github.com/Heey-Global/verity/compare/v1.5.2...v1.5.3) (2026-09-23)


### Bug Fixes

* **deploy:** reconcile host Docker runtimes before activating a release ([#660](https://github.com/Heey-Global/verity/issues/660)) ([b5053a3](https://github.com/Heey-Global/verity/commit/b5053a345e5ac661e5188c46d18dcc428c107eb7))

## [1.5.2](https://github.com/Heey-Global/verity/compare/v1.5.1...v1.5.2) (2026-09-23)


### Bug Fixes

* **runner:** run project sandboxes under a gVisor runtime that can host the Runner ([#658](https://github.com/Heey-Global/verity/issues/658)) ([d79c42c](https://github.com/Heey-Global/verity/commit/d79c42c7533ad1538426ef25a2f40962cc1d9fa0))

## [1.5.1](https://github.com/Heey-Global/verity/compare/v1.5.0...v1.5.1) (2026-09-23)


### Bug Fixes

* **runner:** start the Runner when the sandbox runtime lacks Landlock ([#656](https://github.com/Heey-Global/verity/issues/656)) ([60650cd](https://github.com/Heey-Global/verity/commit/60650cd0e9b21b808d959b7f0ff213d94cc0eef1))

## [1.5.0](https://github.com/Heey-Global/verity/compare/v1.4.9...v1.5.0) (2026-09-23)


### Features

* **explorer:** delete files across roots ([#647](https://github.com/Heey-Global/verity/issues/647)) ([eb35172](https://github.com/Heey-Global/verity/commit/eb35172f39863b0f1635f9012b020be429866adb))
* **knowledge:** add writable insights and shared publishing ([#651](https://github.com/Heey-Global/verity/issues/651)) ([917d95b](https://github.com/Heey-Global/verity/commit/917d95beac1efd9c48c9663d0803f807987239a2))


### Bug Fixes

* **attachments:** report empty files before send ([#648](https://github.com/Heey-Global/verity/issues/648)) ([7ea0d65](https://github.com/Heey-Global/verity/commit/7ea0d65570c8577478f665c30942a25f4c72c8cd))
* **knowledge:** preserve Unicode attachment names ([#646](https://github.com/Heey-Global/verity/issues/646)) ([9040ca7](https://github.com/Heey-Global/verity/commit/9040ca70585e96d74f3fc2eef20e55b221faecd4))

## [1.4.9](https://github.com/Heey-Global/verity/compare/v1.4.8...v1.4.9) (2026-09-22)


### Bug Fixes

* **store:** clear session log rows in the legacy Wiki cleanup ([#644](https://github.com/Heey-Global/verity/issues/644)) ([c4942ce](https://github.com/Heey-Global/verity/commit/c4942ceb972cf2c6d9bdede480ad0ee7f06346f5)), closes [#643](https://github.com/Heey-Global/verity/issues/643)

## [1.4.8](https://github.com/Heey-Global/verity/compare/v1.4.7...v1.4.8) (2026-09-22)


### Bug Fixes

* **knowledge:** retire legacy Wiki job writes ([#642](https://github.com/Heey-Global/verity/issues/642)) ([c209088](https://github.com/Heey-Global/verity/commit/c2090880ae2eea18f5f8c4ba7d64897b6eb6c3ea))
* **server:** forward knowledge data root ([#641](https://github.com/Heey-Global/verity/issues/641)) ([262c0cc](https://github.com/Heey-Global/verity/commit/262c0cc8071292f6695b93f5f347ede5735fdb45))
* **server:** forward Uplink control-plane dependencies ([#638](https://github.com/Heey-Global/verity/issues/638)) ([1b9eff6](https://github.com/Heey-Global/verity/commit/1b9eff6d594904cbd7d9bc552fdc1334d43c522d))

## [1.4.7](https://github.com/Heey-Global/verity/compare/v1.4.6...v1.4.7) (2026-09-22)


### Bug Fixes

* **files:** verify knowledge explorer roots ([#629](https://github.com/Heey-Global/verity/issues/629)) ([d0bb634](https://github.com/Heey-Global/verity/commit/d0bb63468377183861538a6da5dbc215db1d26b5))
* **server:** recover from stalled Uplink lease close ([#632](https://github.com/Heey-Global/verity/issues/632)) ([8203fd5](https://github.com/Heey-Global/verity/commit/8203fd5d4d086948963a5ab8338eaac482809dcc))

## [1.4.6](https://github.com/Heey-Global/verity/compare/v1.4.5...v1.4.6) (2026-09-22)


### Bug Fixes

* **deps:** update dependency @fastify/websocket to v11.3.1 ([#621](https://github.com/Heey-Global/verity/issues/621)) ([e8ef31a](https://github.com/Heey-Global/verity/commit/e8ef31ade26373a2df850cdfc60a9adf87299a36))

## [1.4.5](https://github.com/Heey-Global/verity/compare/v1.4.4...v1.4.5) (2026-09-21)


### Bug Fixes

* **server:** preserve active sandbox wake state ([#609](https://github.com/Heey-Global/verity/issues/609)) ([ace8380](https://github.com/Heey-Global/verity/commit/ace8380533407660be4aa04d2e3c2c323700cd20))
* **server:** preserve sleeping sandbox on inspect failure ([#612](https://github.com/Heey-Global/verity/issues/612)) ([a9612a0](https://github.com/Heey-Global/verity/commit/a9612a0d7127482f3bd848c198cb0ead88f03132))
* **server:** report live public preview availability ([#611](https://github.com/Heey-Global/verity/issues/611)) ([fa284e4](https://github.com/Heey-Global/verity/commit/fa284e416698936de28a4b50bb8377e00d5a8571))

## [1.4.4](https://github.com/Heey-Global/verity/compare/v1.4.3...v1.4.4) (2026-09-21)


### Bug Fixes

* **server:** reconcile sandbox gateway identities ([#604](https://github.com/Heey-Global/verity/issues/604)) ([a0cb3ee](https://github.com/Heey-Global/verity/commit/a0cb3ee19cb429513aab107007a3616ff1a269fc))
* **status:** stop badging transient Sandbox lifecycle failures as crashed ([#605](https://github.com/Heey-Global/verity/issues/605)) ([b67908a](https://github.com/Heey-Global/verity/commit/b67908a92d4ae0962d85e5bad72a13bdbbcf10d2))

## [1.4.3](https://github.com/Heey-Global/verity/compare/v1.4.2...v1.4.3) (2026-09-21)


### Bug Fixes

* **knowledge:** restore Wiki runtime traversal ([#601](https://github.com/Heey-Global/verity/issues/601)) ([a79bb0c](https://github.com/Heey-Global/verity/commit/a79bb0c0eb95d09a8810583d930d9b92a262d7ba))
* **server:** persist Uplink identity before cleanup ([#600](https://github.com/Heey-Global/verity/issues/600)) ([ed6d3e1](https://github.com/Heey-Global/verity/commit/ed6d3e11311abb7700a6402c8da0de211698c30d))

## [1.4.2](https://github.com/Heey-Global/verity/compare/v1.4.1...v1.4.2) (2026-09-21)


### Bug Fixes

* **knowledge:** complete isolated home before ownership handoff ([#597](https://github.com/Heey-Global/verity/issues/597)) ([7373344](https://github.com/Heey-Global/verity/commit/7373344de46ec3c591ed15c22f386a4392d7cd99))
* **mobile:** restage OTA after promotion ([#592](https://github.com/Heey-Global/verity/issues/592)) ([4d9b9b4](https://github.com/Heey-Global/verity/commit/4d9b9b45922a4ad6ec85ea75f7d918671377c2d4))

## [1.4.1](https://github.com/Heey-Global/verity/compare/v1.4.0...v1.4.1) (2026-09-21)


### Bug Fixes

* **knowledge:** require a global maintenance model ([#590](https://github.com/Heey-Global/verity/issues/590)) ([fa8b5b1](https://github.com/Heey-Global/verity/commit/fa8b5b1360b979e2805cdd80aaa9341280ed56bd))
* **server:** spawn into sleeping projects without reprovisioning ([#586](https://github.com/Heey-Global/verity/issues/586)) ([6bc4c45](https://github.com/Heey-Global/verity/commit/6bc4c45262ce326bbbe7e015683f10b4b5476bb6))
* **server:** wire Uplink control logging ([#589](https://github.com/Heey-Global/verity/issues/589)) ([5cd3a19](https://github.com/Heey-Global/verity/commit/5cd3a1970fd020664d22361e9a23385fc6f0ff3e))

## [1.4.0](https://github.com/Heey-Global/verity/compare/v1.3.3...v1.4.0) (2026-09-21)


### Features

* **knowledge:** automate wiki maintenance ([#566](https://github.com/Heey-Global/verity/issues/566)) ([6e77fe9](https://github.com/Heey-Global/verity/commit/6e77fe9ece6a1655d6fbf89a93af271221da79a9))
* **mobile:** show transient dependency status ([#579](https://github.com/Heey-Global/verity/issues/579)) ([422e76f](https://github.com/Heey-Global/verity/commit/422e76fab7420db941b09280755ea1ea79efcecb))


### Bug Fixes

* **deps:** update dependency fastify to v5.12.5 ([#576](https://github.com/Heey-Global/verity/issues/576)) ([5dc33b1](https://github.com/Heey-Global/verity/commit/5dc33b1b4f9f094ebe8a6060448ea6c5e0e05cf2))
* **server:** serialize wiki maintenance debounce writes ([#584](https://github.com/Heey-Global/verity/issues/584)) ([c2ddc37](https://github.com/Heey-Global/verity/commit/c2ddc3724cb81b58beb983ea0950f6a63cad858b))
* **uplink:** recover from temporary control refusals ([#582](https://github.com/Heey-Global/verity/issues/582)) ([1be7402](https://github.com/Heey-Global/verity/commit/1be74027198693d47fe94a024a3f129f3eaebdce))


### Performance Improvements

* **server:** read the overview projection as a bounded tail ([#583](https://github.com/Heey-Global/verity/issues/583)) ([75bc53c](https://github.com/Heey-Global/verity/commit/75bc53c3398cd821338953f10e9897c4bcb236a8))
* **store:** sum session token totals in SQL ([#581](https://github.com/Heey-Global/verity/issues/581)) ([b005737](https://github.com/Heey-Global/verity/commit/b005737229c237acf514d6eecfe8c8cd9ef255c9))

## [1.3.3](https://github.com/Heey-Global/verity/compare/v1.3.2...v1.3.3) (2026-09-20)


### Bug Fixes

* **server:** diagnose MCP gateway bearer rejection ([#562](https://github.com/Heey-Global/verity/issues/562)) ([e160bb7](https://github.com/Heey-Global/verity/commit/e160bb71491e0f593ae86a7833a9c753dbf58e70))
* **server:** exclude waking turn from busy check ([#564](https://github.com/Heey-Global/verity/issues/564)) ([a80392c](https://github.com/Heey-Global/verity/commit/a80392ce871efc16b2641d07959e8b7c3e39b03d))

## [1.3.2](https://github.com/Heey-Global/verity/compare/v1.3.1...v1.3.2) (2026-09-20)


### Bug Fixes

* **knowledge:** hide unadded repositories ([#556](https://github.com/Heey-Global/verity/issues/556)) ([c4a7c64](https://github.com/Heey-Global/verity/commit/c4a7c64e8eb19ca3d52cdd75d710cdfe3065682c))
* **server:** wake sleeping sandbox on session turn ([#559](https://github.com/Heey-Global/verity/issues/559)) ([471d9c6](https://github.com/Heey-Global/verity/commit/471d9c6e7389a54c57ac84458901cb4217c21a3a))


### Performance Improvements

* **server:** scope large body limits to upload routes ([#555](https://github.com/Heey-Global/verity/issues/555)) ([ca5ee6e](https://github.com/Heey-Global/verity/commit/ca5ee6e2ed3f7750284d0576f1fb78dbbe80feb0))

## [1.3.1](https://github.com/Heey-Global/verity/compare/v1.3.0...v1.3.1) (2026-09-20)


### Performance Improvements

* **server:** bound activity projection reads ([#557](https://github.com/Heey-Global/verity/issues/557)) ([87eb98e](https://github.com/Heey-Global/verity/commit/87eb98eb6ad3058bbeb7b5e8aee08c50420bd943))

## [1.3.0](https://github.com/Heey-Global/verity/compare/v1.2.0...v1.3.0) (2026-09-20)


### Features

* **knowledge:** add managed project wikis ([#539](https://github.com/Heey-Global/verity/issues/539)) ([f9476a3](https://github.com/Heey-Global/verity/commit/f9476a3b79850d911d2c63bcf363189d450d0f4b))
* **server:** add operator-only memory diagnostics route ([#551](https://github.com/Heey-Global/verity/issues/551)) ([6f9db14](https://github.com/Heey-Global/verity/commit/6f9db14d006a7ff2b2141eb25e441af55d6644fc))


### Bug Fixes

* **server:** make sandbox idle sleep unconditional ([#549](https://github.com/Heey-Global/verity/issues/549)) ([c4bc3c7](https://github.com/Heey-Global/verity/commit/c4bc3c758c48fb42e27a1509024b8f2dc6c1441f))

## [1.2.0](https://github.com/Heey-Global/verity/compare/v1.1.0...v1.2.0) (2026-09-20)


### Features

* **server:** sleep idle project sandboxes ([#547](https://github.com/Heey-Global/verity/issues/547)) ([9ade70a](https://github.com/Heey-Global/verity/commit/9ade70a7ae9e9caf2dedd1a7131bed88a8fad430))
* **server:** wake sleeping projects for queued work ([#544](https://github.com/Heey-Global/verity/issues/544)) ([cdbe23b](https://github.com/Heey-Global/verity/commit/cdbe23b4547744df1f497492bd83e388b056e23e))


### Bug Fixes

* **sandbox:** serialize Codex SQLite initialization ([#542](https://github.com/Heey-Global/verity/issues/542)) ([d65a73d](https://github.com/Heey-Global/verity/commit/d65a73de17395ae4518b6bba4cbca239bb6d869b))

## [1.1.0](https://github.com/Heey-Global/verity/compare/v1.0.0...v1.1.0) (2026-09-20)


### Features

* **server:** add project sandbox sleep and wake ([#538](https://github.com/Heey-Global/verity/issues/538)) ([5e8054b](https://github.com/Heey-Global/verity/commit/5e8054b8f938b20ddc3a7b7ffd57509bdde942de))

## [1.0.0](https://github.com/Heey-Global/verity/compare/v0.17.0...v1.0.0) (2026-09-20)


### ⚠ BREAKING CHANGES

* **control-plane:** the control-plane Runner must be recreated after the Server image is deployed, in that order. A Runner from an older image refuses OpenCode turns at the spawn broker; one with an older spec runs OpenCode without its provider configuration. Claude and Codex control-plane turns are unaffected by either. Managed deployments reconcile themselves; Compose deployments recreate the Runner by hand. See docs/runbooks/opencode-brokered-tools-container-refresh.md.
* **secrets:** admit OpenCode to the brokered Verity tools ([#527](https://github.com/Heey-Global/verity/issues/527))

### Features

* **control-plane:** run OpenCode turns on the dedicated Runner ([#532](https://github.com/Heey-Global/verity/issues/532)) ([eb39376](https://github.com/Heey-Global/verity/commit/eb3937607c3d35a21198f1e3d9a1d7567a66ff47))
* **secrets:** admit OpenCode to the brokered Verity tools ([#527](https://github.com/Heey-Global/verity/issues/527)) ([b3a440e](https://github.com/Heey-Global/verity/commit/b3a440eec7c0581453e3e98876340a54130eb05e))
* **server:** retain recent Verity release images ([#536](https://github.com/Heey-Global/verity/issues/536)) ([788d3ea](https://github.com/Heey-Global/verity/commit/788d3ea540271ed4e36dd9aee2c24a208acfe936))


### Bug Fixes

* **knowledge:** streamline explorer and enable access across model backends ([#531](https://github.com/Heey-Global/verity/issues/531)) ([d213999](https://github.com/Heey-Global/verity/commit/d213999edc8f4eabcee56952420f47eeee880744))


### Performance Improvements

* **server:** load companion runtimes without the server module graph ([#534](https://github.com/Heey-Global/verity/issues/534)) ([b9d18e6](https://github.com/Heey-Global/verity/commit/b9d18e615fa3689b60ee4c025afbdc111d512a62))

## [0.17.0](https://github.com/Heey-Global/verity/compare/v0.16.4...v0.17.0) (2026-09-20)


### Features

* add managed knowledge library with project access grants ([#526](https://github.com/Heey-Global/verity/issues/526)) ([e92ca3b](https://github.com/Heey-Global/verity/commit/e92ca3b8701c798406536aa46129daa19ec128b3))

## [0.16.4](https://github.com/Heey-Global/verity/compare/v0.16.3...v0.16.4) (2026-09-19)


### Bug Fixes

* **update:** recover generation server deployments ([#517](https://github.com/Heey-Global/verity/issues/517)) ([d946bb7](https://github.com/Heey-Global/verity/commit/d946bb7c6e4647fe7fa5590283a2ca3a77e98dec))
* **workspace:** invalidate access token after reconnect ([#521](https://github.com/Heey-Global/verity/issues/521)) ([aaa236d](https://github.com/Heey-Global/verity/commit/aaa236d62fe3c72f56c4243c37d27a6f2300b381))

## [0.16.3](https://github.com/Heey-Global/verity/compare/v0.16.2...v0.16.3) (2026-09-19)


### Bug Fixes

* **update:** permit verified forward schema upgrades ([#516](https://github.com/Heey-Global/verity/issues/516)) ([163568a](https://github.com/Heey-Global/verity/commit/163568a971eeae500e8622ac40786adaeb2ccc45))
* **update:** recover blocked updates through verified schema bridges ([#513](https://github.com/Heey-Global/verity/issues/513)) ([140a89f](https://github.com/Heey-Global/verity/commit/140a89ff90cb2141bb116ccd2103173ea0cdf179))
* **workspace:** use shared Google OAuth client ([#515](https://github.com/Heey-Global/verity/issues/515)) ([3f16de1](https://github.com/Heey-Global/verity/commit/3f16de1c80543c75d4e5b48fde0add8e81214b7e))

## [0.16.2](https://github.com/Heey-Global/verity/compare/v0.16.1...v0.16.2) (2026-09-19)


### Bug Fixes

* **workspace:** add Google OAuth client ID setting ([#510](https://github.com/Heey-Global/verity/issues/510)) ([d9c4217](https://github.com/Heey-Global/verity/commit/d9c4217c8ca5ea445915477d49295a889b7ee043))

## [0.16.1](https://github.com/Heey-Global/verity/compare/v0.16.0...v0.16.1) (2026-09-19)


### Bug Fixes

* **release:** gate updates on image schema compatibility ([#507](https://github.com/Heey-Global/verity/issues/507)) ([03eebe6](https://github.com/Heey-Global/verity/commit/03eebe690897bf5cf36a8413a0b7bc518bdccd95))

## [0.16.0](https://github.com/Heey-Global/verity/compare/v0.15.1...v0.16.0) (2026-09-19)


### Features

* **workspace:** edit Google Docs and Sheets ([#503](https://github.com/Heey-Global/verity/issues/503)) ([d72ae01](https://github.com/Heey-Global/verity/commit/d72ae0163f5af3a64e448b766bb185ff2a5fd492))


### Bug Fixes

* **mobile:** retire answered permission prompts ([#502](https://github.com/Heey-Global/verity/issues/502)) ([2608a21](https://github.com/Heey-Global/verity/commit/2608a213d537cbc2362ede645d03e654c94b104a))
* **secrets:** load legacy trusted CLI policies ([#504](https://github.com/Heey-Global/verity/issues/504)) ([a728ae8](https://github.com/Heey-Global/verity/commit/a728ae80707af002a1ecc9013412d3b0bffc3f8e))
* **server:** answer project fold writes from the written row ([#497](https://github.com/Heey-Global/verity/issues/497)) ([d5620ac](https://github.com/Heey-Global/verity/commit/d5620ac6fe6e34a27dc0c16fa4020159ed9fedec))

## [0.15.1](https://github.com/Heey-Global/verity/compare/v0.15.0...v0.15.1) (2026-09-19)


### Bug Fixes

* **deps:** update dependency kysely to v0.29.6 ([#488](https://github.com/Heey-Global/verity/issues/488)) ([5c45bb6](https://github.com/Heey-Global/verity/commit/5c45bb62d8e4406918b29bd9c5d5db64e083c8d0))
* **secrets:** accept approved dynamic directory arguments and expose validation rules ([#495](https://github.com/Heey-Global/verity/issues/495)) ([127d6df](https://github.com/Heey-Global/verity/commit/127d6df24a5bca1ded72e60100849ad48cba5ff4))

## [0.15.0](https://github.com/Heey-Global/verity/compare/v0.14.0...v0.15.0) (2026-09-18)


### Features

* **mobile:** improve paired device management ([#469](https://github.com/Heey-Global/verity/issues/469)) ([f16b76d](https://github.com/Heey-Global/verity/commit/f16b76de124619b75a689a668d16bd4122e544cb))
* **secrets:** support generic credential headers ([#481](https://github.com/Heey-Global/verity/issues/481)) ([9a3c217](https://github.com/Heey-Global/verity/commit/9a3c2170a9d3c454b490807b038c6fd77bfe3cb5))


### Bug Fixes

* **release:** preserve toolkit provenance in valid metadata ([#471](https://github.com/Heey-Global/verity/issues/471)) ([d01f7e1](https://github.com/Heey-Global/verity/commit/d01f7e1d7d32594ac37c4bfb7a045e88967dfe98))

## [0.14.0](https://github.com/Heey-Global/verity/compare/v0.13.2...v0.14.0) (2026-09-18)


### Features

* **opencode:** add reliable model selection ([#453](https://github.com/Heey-Global/verity/issues/453)) ([12e715e](https://github.com/Heey-Global/verity/commit/12e715e41d5859a91b96afa8465caf5d39b1251e))


### Bug Fixes

* **installer:** repair stopped servers and automate installed acceptance ([#458](https://github.com/Heey-Global/verity/issues/458)) ([851159f](https://github.com/Heey-Global/verity/commit/851159fb95d074fcc3fb3a9d16261ce3364f8f47))
* **mobile:** search OpenCode models and preserve availability selections ([#462](https://github.com/Heey-Global/verity/issues/462)) ([56d8a94](https://github.com/Heey-Global/verity/commit/56d8a94a1aa41d9e14ccaf1fb4aa8918f536d2c1))
* **release:** ignore stale server release drafts ([#461](https://github.com/Heey-Global/verity/issues/461)) ([2f9e12a](https://github.com/Heey-Global/verity/commit/2f9e12a32997af3da1664ed34e57d4906f9630a4))
* **release:** separate planning and batch immutable OTA candidates ([#454](https://github.com/Heey-Global/verity/issues/454)) ([16d7c27](https://github.com/Heey-Global/verity/commit/16d7c27d0ed534e873f02fb8f29a49a6e68b9fe0))

## [0.13.2](https://github.com/Heey-Global/verity/compare/v0.13.1...v0.13.2) (2026-09-17)


### Bug Fixes

* **secrets:** allow trusted CLI secret directory traversal ([#449](https://github.com/Heey-Global/verity/issues/449)) ([4306ecd](https://github.com/Heey-Global/verity/commit/4306ecd41af26eb4484bff242daa1bb732a8bb06))
* **server:** surface sandbox updates blocked by running turns ([#446](https://github.com/Heey-Global/verity/issues/446)) ([50b74fc](https://github.com/Heey-Global/verity/commit/50b74fcd5cb2d79370ff7bcfcf1221445f694f8c))

## [0.13.1](https://github.com/Heey-Global/verity/compare/v0.13.0...v0.13.1) (2026-09-17)


### Bug Fixes

* **secrets:** isolate trusted CLI secret files ([#443](https://github.com/Heey-Global/verity/issues/443)) ([8fa1726](https://github.com/Heey-Global/verity/commit/8fa1726a69da368860c87aea21fdc6bc9f53b386))

## [0.13.0](https://github.com/Heey-Global/verity/compare/v0.12.0...v0.13.0) (2026-09-17)


### Features

* **deploy:** enable arm64 hosts ([#332](https://github.com/Heey-Global/verity/issues/332)) ([eb92547](https://github.com/Heey-Global/verity/commit/eb9254752fbfd70e10832c0ba8c8640b159d4797))
* **opencode:** discover provider models automatically ([#423](https://github.com/Heey-Global/verity/issues/423)) ([2652974](https://github.com/Heey-Global/verity/commit/2652974c14de601cb907630c471d1491dd6d7d2d))
* **release:** publish arm64 release channel ([#322](https://github.com/Heey-Global/verity/issues/322)) ([ad34d7a](https://github.com/Heey-Global/verity/commit/ad34d7a6a023c44f0c5948232d1f21c95165d33d))
* **security:** enable arm64 brokered secrets ([#337](https://github.com/Heey-Global/verity/issues/337)) ([529e19e](https://github.com/Heey-Global/verity/commit/529e19e7aee1e657f22fef938afb2d1043e68dba))


### Bug Fixes

* **installer:** correct first-install setup ([#249](https://github.com/Heey-Global/verity/issues/249)) ([2888c1b](https://github.com/Heey-Global/verity/commit/2888c1b7480f7cc60644a07f34af553eaf4d79b4))
* **installer:** prevent stale interactive reinstall ([#379](https://github.com/Heey-Global/verity/issues/379)) ([d71dc54](https://github.com/Heey-Global/verity/commit/d71dc54e464fb7ed09fcbdef0fb35010683499d2))
* **provisioner:** rebuild images with external devcontainer inputs ([#413](https://github.com/Heey-Global/verity/issues/413)) ([85e2dbc](https://github.com/Heey-Global/verity/commit/85e2dbc6e546bf1f37825dbbb2b1b947e082b8e9))
* **secrets:** preserve trusted CLI turn capability ([#409](https://github.com/Heey-Global/verity/issues/409)) ([0a8edfd](https://github.com/Heey-Global/verity/commit/0a8edfdbe309b7a5801a77f0e76f3b368ea83d69))
* **secrets:** redact decoded trusted CLI file credentials ([#393](https://github.com/Heey-Global/verity/issues/393)) ([c348055](https://github.com/Heey-Global/verity/commit/c348055f04cff326ab4d6a7ac97c4599e792ab95))
* **server:** release GitHub token cache fix ([#242](https://github.com/Heey-Global/verity/issues/242)) ([e0f8185](https://github.com/Heey-Global/verity/commit/e0f81851952eeaa36d3ffe654966037840fd5e16))
* **server:** release runner permission repair ([#330](https://github.com/Heey-Global/verity/issues/330)) ([1283539](https://github.com/Heey-Global/verity/commit/1283539c3af3d63998e0537d991bb537f2b0e459))
* **server:** release sandbox recovery and PR discovery fixes ([#404](https://github.com/Heey-Global/verity/issues/404)) ([41b18af](https://github.com/Heey-Global/verity/commit/41b18afae63c987f3cde163ff9d445cdfd32c4b1))
* **setup:** initialize managed runner state ([#370](https://github.com/Heey-Global/verity/issues/370)) ([35b343a](https://github.com/Heey-Global/verity/commit/35b343a2b3e0860a76af1294005c8714bdf68cf1))
* **setup:** repair fresh managed installation ([#338](https://github.com/Heey-Global/verity/issues/338)) ([191e181](https://github.com/Heey-Global/verity/commit/191e1817fba58f23ce3b01e610d8ad79e8b137b1))

## [0.12.0](https://github.com/Heey-Global/verity/compare/v0.11.0...v0.12.0) (2026-09-17)


### Features

* **deploy:** enable arm64 hosts ([#332](https://github.com/Heey-Global/verity/issues/332)) ([eb92547](https://github.com/Heey-Global/verity/commit/eb9254752fbfd70e10832c0ba8c8640b159d4797))
* **opencode:** discover provider models automatically ([#423](https://github.com/Heey-Global/verity/issues/423)) ([2652974](https://github.com/Heey-Global/verity/commit/2652974c14de601cb907630c471d1491dd6d7d2d))
* **release:** publish arm64 release channel ([#322](https://github.com/Heey-Global/verity/issues/322)) ([ad34d7a](https://github.com/Heey-Global/verity/commit/ad34d7a6a023c44f0c5948232d1f21c95165d33d))
* **security:** enable arm64 brokered secrets ([#337](https://github.com/Heey-Global/verity/issues/337)) ([529e19e](https://github.com/Heey-Global/verity/commit/529e19e7aee1e657f22fef938afb2d1043e68dba))


### Bug Fixes

* **installer:** correct first-install setup ([#249](https://github.com/Heey-Global/verity/issues/249)) ([2888c1b](https://github.com/Heey-Global/verity/commit/2888c1b7480f7cc60644a07f34af553eaf4d79b4))
* **installer:** prevent stale interactive reinstall ([#379](https://github.com/Heey-Global/verity/issues/379)) ([d71dc54](https://github.com/Heey-Global/verity/commit/d71dc54e464fb7ed09fcbdef0fb35010683499d2))
* **provisioner:** rebuild images with external devcontainer inputs ([#413](https://github.com/Heey-Global/verity/issues/413)) ([85e2dbc](https://github.com/Heey-Global/verity/commit/85e2dbc6e546bf1f37825dbbb2b1b947e082b8e9))
* **secrets:** preserve trusted CLI turn capability ([#409](https://github.com/Heey-Global/verity/issues/409)) ([0a8edfd](https://github.com/Heey-Global/verity/commit/0a8edfdbe309b7a5801a77f0e76f3b368ea83d69))
* **secrets:** redact decoded trusted CLI file credentials ([#393](https://github.com/Heey-Global/verity/issues/393)) ([c348055](https://github.com/Heey-Global/verity/commit/c348055f04cff326ab4d6a7ac97c4599e792ab95))
* **server:** release GitHub token cache fix ([#242](https://github.com/Heey-Global/verity/issues/242)) ([e0f8185](https://github.com/Heey-Global/verity/commit/e0f81851952eeaa36d3ffe654966037840fd5e16))
* **server:** release runner permission repair ([#330](https://github.com/Heey-Global/verity/issues/330)) ([1283539](https://github.com/Heey-Global/verity/commit/1283539c3af3d63998e0537d991bb537f2b0e459))
* **server:** release sandbox recovery and PR discovery fixes ([#404](https://github.com/Heey-Global/verity/issues/404)) ([41b18af](https://github.com/Heey-Global/verity/commit/41b18afae63c987f3cde163ff9d445cdfd32c4b1))
* **setup:** initialize managed runner state ([#370](https://github.com/Heey-Global/verity/issues/370)) ([35b343a](https://github.com/Heey-Global/verity/commit/35b343a2b3e0860a76af1294005c8714bdf68cf1))
* **setup:** repair fresh managed installation ([#338](https://github.com/Heey-Global/verity/issues/338)) ([191e181](https://github.com/Heey-Global/verity/commit/191e1817fba58f23ce3b01e610d8ad79e8b137b1))

## [0.11.0](https://github.com/Heey-Global/verity/compare/v0.10.5...v0.11.0) (2026-09-17)


### Features

* **opencode:** discover provider models automatically ([#423](https://github.com/Heey-Global/verity/issues/423)) ([2652974](https://github.com/Heey-Global/verity/commit/2652974c14de601cb907630c471d1491dd6d7d2d))

## [0.10.5](https://github.com/Heey-Global/verity/compare/v0.10.4...v0.10.5) (2026-09-17)


### Bug Fixes

* **provisioner:** rebuild images with external devcontainer inputs ([#413](https://github.com/Heey-Global/verity/issues/413)) ([85e2dbc](https://github.com/Heey-Global/verity/commit/85e2dbc6e546bf1f37825dbbb2b1b947e082b8e9))

## [0.10.4](https://github.com/Heey-Global/verity/compare/v0.10.3...v0.10.4) (2026-09-16)


### Bug Fixes

* **server:** release sandbox recovery and PR discovery fixes ([#404](https://github.com/Heey-Global/verity/issues/404)) ([41b18af](https://github.com/Heey-Global/verity/commit/41b18afae63c987f3cde163ff9d445cdfd32c4b1))

## [0.10.3](https://github.com/Heey-Global/verity/compare/v0.10.2...v0.10.3) (2026-09-16)


### Bug Fixes

* **secrets:** redact decoded trusted CLI file credentials ([#393](https://github.com/Heey-Global/verity/issues/393)) ([c348055](https://github.com/Heey-Global/verity/commit/c348055f04cff326ab4d6a7ac97c4599e792ab95))

## [0.10.2](https://github.com/Heey-Global/verity/compare/v0.10.1...v0.10.2) (2026-09-16)


### Bug Fixes

* **installer:** prevent stale interactive reinstall ([#379](https://github.com/Heey-Global/verity/issues/379)) ([d71dc54](https://github.com/Heey-Global/verity/commit/d71dc54e464fb7ed09fcbdef0fb35010683499d2))

## [0.10.1](https://github.com/Heey-Global/verity/compare/v0.10.0...v0.10.1) (2026-09-15)


### Bug Fixes

* **setup:** initialize managed runner state ([#370](https://github.com/Heey-Global/verity/issues/370)) ([35b343a](https://github.com/Heey-Global/verity/commit/35b343a2b3e0860a76af1294005c8714bdf68cf1))

## [0.10.0](https://github.com/Heey-Global/verity/compare/v0.9.0...v0.10.0) (2026-09-15)


### Features

* **deploy:** enable arm64 hosts ([#332](https://github.com/Heey-Global/verity/issues/332)) ([eb92547](https://github.com/Heey-Global/verity/commit/eb9254752fbfd70e10832c0ba8c8640b159d4797))
* **release:** publish arm64 release channel ([#322](https://github.com/Heey-Global/verity/issues/322)) ([ad34d7a](https://github.com/Heey-Global/verity/commit/ad34d7a6a023c44f0c5948232d1f21c95165d33d))
* **security:** enable arm64 brokered secrets ([#337](https://github.com/Heey-Global/verity/issues/337)) ([529e19e](https://github.com/Heey-Global/verity/commit/529e19e7aee1e657f22fef938afb2d1043e68dba))


### Bug Fixes

* **installer:** correct first-install setup ([#249](https://github.com/Heey-Global/verity/issues/249)) ([2888c1b](https://github.com/Heey-Global/verity/commit/2888c1b7480f7cc60644a07f34af553eaf4d79b4))
* **server:** release GitHub token cache fix ([#242](https://github.com/Heey-Global/verity/issues/242)) ([e0f8185](https://github.com/Heey-Global/verity/commit/e0f81851952eeaa36d3ffe654966037840fd5e16))
* **server:** release runner permission repair ([#330](https://github.com/Heey-Global/verity/issues/330)) ([1283539](https://github.com/Heey-Global/verity/commit/1283539c3af3d63998e0537d991bb537f2b0e459))
* **setup:** repair fresh managed installation ([#338](https://github.com/Heey-Global/verity/issues/338)) ([191e181](https://github.com/Heey-Global/verity/commit/191e1817fba58f23ce3b01e610d8ad79e8b137b1))

## [0.5.0](https://github.com/Heey-Global/verity/compare/v0.4.1...v0.5.0) (2026-09-15)


### Features

* **security:** enable arm64 brokered secrets ([#337](https://github.com/Heey-Global/verity/issues/337)) ([529e19e](https://github.com/Heey-Global/verity/commit/529e19e7aee1e657f22fef938afb2d1043e68dba))

## [0.4.1](https://github.com/Heey-Global/verity/compare/v0.4.0...v0.4.1) (2026-09-14)


### Bug Fixes

* **setup:** repair fresh managed installation ([#338](https://github.com/Heey-Global/verity/issues/338)) ([191e181](https://github.com/Heey-Global/verity/commit/191e1817fba58f23ce3b01e610d8ad79e8b137b1))

## [0.4.0](https://github.com/Heey-Global/verity/compare/v0.3.1...v0.4.0) (2026-09-14)


### Features

* **deploy:** enable arm64 hosts ([#332](https://github.com/Heey-Global/verity/issues/332)) ([eb92547](https://github.com/Heey-Global/verity/commit/eb9254752fbfd70e10832c0ba8c8640b159d4797))

## [0.3.1](https://github.com/Heey-Global/verity/compare/v0.3.0...v0.3.1) (2026-09-14)


### Bug Fixes

* **server:** release runner permission repair ([#330](https://github.com/Heey-Global/verity/issues/330)) ([1283539](https://github.com/Heey-Global/verity/commit/1283539c3af3d63998e0537d991bb537f2b0e459))

## [0.3.0](https://github.com/Heey-Global/verity/compare/v0.2.2...v0.3.0) (2026-09-14)


### Features

* **release:** publish arm64 release channel ([#322](https://github.com/Heey-Global/verity/issues/322)) ([ad34d7a](https://github.com/Heey-Global/verity/commit/ad34d7a6a023c44f0c5948232d1f21c95165d33d))

## [0.2.2](https://github.com/Heey-Global/verity/compare/v0.2.1...v0.2.2) (2026-09-14)


### Bug Fixes

* **installer:** correct first-install setup ([#249](https://github.com/Heey-Global/verity/issues/249)) ([2888c1b](https://github.com/Heey-Global/verity/commit/2888c1b7480f7cc60644a07f34af553eaf4d79b4))

## [0.2.1](https://github.com/Heey-Global/verity/compare/v0.2.0...v0.2.1) (2026-09-13)


### Bug Fixes

* **server:** release GitHub token cache fix ([#242](https://github.com/Heey-Global/verity/issues/242)) ([e0f8185](https://github.com/Heey-Global/verity/commit/e0f81851952eeaa36d3ffe654966037840fd5e16))

## [0.2.0](https://github.com/Heey-Global/verity/compare/v0.1.1...v0.2.0) (2026-09-13)


### Features

* **mcp:** support OAuth connections ([#225](https://github.com/Heey-Global/verity/issues/225)) ([181b277](https://github.com/Heey-Global/verity/commit/181b277eb33371270388e3bc7def4bb417c79821))


### Bug Fixes

* **deps:** update dependency react-native-qrcode-svg to v6.3.24 ([#232](https://github.com/Heey-Global/verity/issues/232)) ([0770303](https://github.com/Heey-Global/verity/commit/0770303c19e3cfbc8e35bf75655c843d6437d71d))

## [0.1.1](https://github.com/Heey-Global/verity/compare/v0.1.0...v0.1.1) (2026-09-12)


### Bug Fixes

* **ci:** disable unconfigured secret canary schedule ([#219](https://github.com/Heey-Global/verity/issues/219)) ([ed6ade5](https://github.com/Heey-Global/verity/commit/ed6ade5edabd2b7b4593a23bd8da7f9f2a6efb08))
* **mobile:** let the GitHub authorization sheet actually present ([#223](https://github.com/Heey-Global/verity/issues/223)) ([03d96f3](https://github.com/Heey-Global/verity/commit/03d96f32b1ad3d4434dc0c5175d91d556dc23f06))
* **release:** bootstrap smoke from the candidate commit ([#221](https://github.com/Heey-Global/verity/issues/221)) ([159d790](https://github.com/Heey-Global/verity/commit/159d7902778850fc66df794f4df53b9a633b1389))

## 0.1.0 (2026-09-12)


### Bug Fixes

* **release:** isolate automation from release notes ([#214](https://github.com/Heey-Global/verity/issues/214)) ([955de6f](https://github.com/Heey-Global/verity/commit/955de6ffd4c891eaeec28d7c4181f21dbe424d9d))
* **server:** repoint the dead sandbox fallbacks at the 0.x train ([#218](https://github.com/Heey-Global/verity/issues/218)) ([6b12947](https://github.com/Heey-Global/verity/commit/6b129474d0f9d64aefdc6bace756754972513ef8))

## Release history before 0.1.0

The Server release train was reset to 0.x on 2026-09-12, before public launch.
The versions it carried until then were cut while the project was private;
their tags, GitHub releases and images no longer exist, so nothing here could
point at them. The commits themselves remain in Git history — none of it was
rewritten.

release-please writes its own `# Changelog` heading above this section when it
cuts the first release, which is why this section carries a heading of its own.
