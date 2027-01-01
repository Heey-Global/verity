# Changelog

## [1.103.11](https://github.com/Heey-Global/verity/compare/mobile-v1.103.10...mobile-v1.103.11) (2027-01-01)


### Bug Fixes

* **deps:** update dependency minimatch to v11.0.28 ([#3818](https://github.com/Heey-Global/verity/issues/3818)) ([6006836](https://github.com/Heey-Global/verity/commit/6006836dd46d09d4e80c84ccb8aa4a2c8cfdda8c))
* **mobile:** answer the next approval card while the previous one is still being sent ([#3833](https://github.com/Heey-Global/verity/issues/3833)) ([7b9eec7](https://github.com/Heey-Global/verity/commit/7b9eec7d10f4b75f917c4db2d8f189aaf64ab31a))
* **session:** queue messages sent while a finished agent's output is still arriving ([#3823](https://github.com/Heey-Global/verity/issues/3823)) ([49290b0](https://github.com/Heey-Global/verity/commit/49290b0ef0bd9821cf8da99f0cde1f7882828c82))
* **session:** show the next pull request of a reused branch in the progress bar ([#3825](https://github.com/Heey-Global/verity/issues/3825)) ([12ddcd8](https://github.com/Heey-Global/verity/commit/12ddcd842253727c3cad222d3d1d225e003c1bf7))
* **vulnerabilities:** open findings from Home and rescan after a merge ([#3824](https://github.com/Heey-Global/verity/issues/3824)) ([e52cb55](https://github.com/Heey-Global/verity/commit/e52cb5575090d5631ad5d361832e0aad270ccdca))

## [1.103.10](https://github.com/Heey-Global/verity/compare/mobile-v1.103.9...mobile-v1.103.10) (2026-12-30)


### Features

* **sandbox:** show what holds a sandbox update and continue by itself ([#3790](https://github.com/Heey-Global/verity/issues/3790)) ([5235053](https://github.com/Heey-Global/verity/commit/523505336bb87ffcbca2e3de609788fca7e1adc6))
* **storage:** remove finished checkouts without a session ([#3788](https://github.com/Heey-Global/verity/issues/3788)) ([62eeded](https://github.com/Heey-Global/verity/commit/62eededcc8151d960f1ebdbb085e58fc5e095168))


### Bug Fixes

* **backup:** isolate Git verification failures in compact backups ([#3783](https://github.com/Heey-Global/verity/issues/3783)) ([083186c](https://github.com/Heey-Global/verity/commit/083186c69f4950d2cc588c14fed60861274622f2))
* **deps:** bump node-forge from 1.4.5 to 1.5.0 ([#3803](https://github.com/Heey-Global/verity/issues/3803)) ([b8dca70](https://github.com/Heey-Global/verity/commit/b8dca701323cbbfb677a8fef9c6b6daf9bb9057f))
* **deps:** update agent clis ([#3795](https://github.com/Heey-Global/verity/issues/3795)) ([11a5e97](https://github.com/Heey-Global/verity/commit/11a5e97517bf65a5968eed1e23a5f154ef2dfeed))
* **deps:** update dependency @agentclientprotocol/claude-agent-acp to v0.120.1 ([#3813](https://github.com/Heey-Global/verity/issues/3813)) ([2bd474c](https://github.com/Heey-Global/verity/commit/2bd474c5b288e10077246e89767df5161caeea76))
* **deps:** update dependency @agentclientprotocol/sdk to v2.16.1 ([#3791](https://github.com/Heey-Global/verity/issues/3791)) ([0cca76c](https://github.com/Heey-Global/verity/commit/0cca76cb1f2695961a4395263f7e363f23393744))
* **deps:** update dependency @fastify/compress to v9.4.3 ([#3792](https://github.com/Heey-Global/verity/issues/3792)) ([e18d9b6](https://github.com/Heey-Global/verity/commit/e18d9b63c0015beafaeac4e6447072b6512cd6c6))
* **deps:** update dependency fast-xml-parser to v5.12.2 ([#3793](https://github.com/Heey-Global/verity/issues/3793)) ([6700d90](https://github.com/Heey-Global/verity/commit/6700d90d3bc5e55a5f28b48a99fb5a5d425674ea))
* **deps:** update dependency minimatch to v11.0.27 ([#3794](https://github.com/Heey-Global/verity/issues/3794)) ([d9af23d](https://github.com/Heey-Global/verity/commit/d9af23d35f9d5d84182293530ec574162b0a13e4))
* **egress:** keep the host service alive on a refused start and verify it on updates ([#3787](https://github.com/Heey-Global/verity/issues/3787)) ([d9d5951](https://github.com/Heey-Global/verity/commit/d9d595184f8e300d6269de49460428e794d50088))
* **mobile:** keep Rebuild available after a failed health request ([#3815](https://github.com/Heey-Global/verity/issues/3815)) ([305c7eb](https://github.com/Heey-Global/verity/commit/305c7eb45a9117933962618250a514d1c6aad5b5))
* **planning:** show one plan card and keep the composer on screen ([#3810](https://github.com/Heey-Global/verity/issues/3810)) ([594e37c](https://github.com/Heey-Global/verity/commit/594e37c18f534703f112fb77a439a6a8912ac075))
* **session:** show CI running beside a review and fade results of a replaced head ([#3789](https://github.com/Heey-Global/verity/issues/3789)) ([690ac35](https://github.com/Heey-Global/verity/commit/690ac35049dcecdbff44814749fb7e496feb8b69))

## [1.103.9](https://github.com/Heey-Global/verity/compare/mobile-v1.103.8...mobile-v1.103.9) (2026-12-27)


### Bug Fixes

* **session:** keep the progress bar on the branch in progress and recover Merge quickly ([#3776](https://github.com/Heey-Global/verity/issues/3776)) ([4065f19](https://github.com/Heey-Global/verity/commit/4065f19ac86a4a9613569e3c5ab6a7ec13b94498))

## [1.103.8](https://github.com/Heey-Global/verity/compare/mobile-v1.103.7...mobile-v1.103.8) (2026-12-27)


### Bug Fixes

* **sandbox:** recover protected cold wakes after direct refresh failures ([#3768](https://github.com/Heey-Global/verity/issues/3768)) ([8fba89f](https://github.com/Heey-Global/verity/commit/8fba89fcaf29018a799ff1bec2fedab5c446b7e7))
* **server:** load the local network block next to newer firewall tables ([#3770](https://github.com/Heey-Global/verity/issues/3770)) ([1031c36](https://github.com/Heey-Global/verity/commit/1031c36666d1925a2b4c3654f78af89cd8e63b0a))

## [1.103.7](https://github.com/Heey-Global/verity/compare/mobile-v1.103.6...mobile-v1.103.7) (2026-12-26)


### Features

* **backup:** keep encrypted remote copies in Verity Backup ([#3760](https://github.com/Heey-Global/verity/issues/3760)) ([77c952e](https://github.com/Heey-Global/verity/commit/77c952eca7a334dcb25764304c8f25a0b336146e))
* **backup:** seal the recovery key between app and server ([#3757](https://github.com/Heey-Global/verity/issues/3757)) ([ce9f520](https://github.com/Heey-Global/verity/commit/ce9f52021eedfdde1f3c88bff509d887785dfe39))
* **backup:** show compact capture progress and incomplete projects in settings ([#3743](https://github.com/Heey-Global/verity/issues/3743)) ([e22e168](https://github.com/Heey-Global/verity/commit/e22e1681da442f2b3e0cac408e4f333855cd778d))
* **server:** require approval for local network access from sandboxes ([d1553d7](https://github.com/Heey-Global/verity/commit/d1553d7edc074d9004c64456a865e2d634ff4a47))
* **storage:** free regenerable folders when retiring approved checkouts ([#3745](https://github.com/Heey-Global/verity/issues/3745)) ([972d073](https://github.com/Heey-Global/verity/commit/972d073ddb4e1eb3a643e2780062ce18c92e2d8e))


### Bug Fixes

* **deps:** update agent clis ([#3749](https://github.com/Heey-Global/verity/issues/3749)) ([02547f1](https://github.com/Heey-Global/verity/commit/02547f1f7dacc49edce2e5b7e45ee8c2fff206fd))
* **deps:** update dependency @agentclientprotocol/sdk to v2.16.0 ([#3753](https://github.com/Heey-Global/verity/issues/3753)) ([77e1c8e](https://github.com/Heey-Global/verity/commit/77e1c8ed08680108addf0d89a59d241ff9adf717))
* **deps:** update dependency @noble/curves to v2.5.2 ([#3750](https://github.com/Heey-Global/verity/issues/3750)) ([a0159b3](https://github.com/Heey-Global/verity/commit/a0159b30b6720b97df2bce224f1e16ef1fce401f))
* **deps:** update dependency @noble/post-quantum to v0.8.1 ([#3751](https://github.com/Heey-Global/verity/issues/3751)) ([0ff9e73](https://github.com/Heey-Global/verity/commit/0ff9e73e52d14b9b11e9357ec1988963b2290287))
* **deps:** update dependency minimatch to v11.0.22 ([#3752](https://github.com/Heey-Global/verity/issues/3752)) ([39d7858](https://github.com/Heey-Global/verity/commit/39d7858e1fd4469ca95ea1516de9553b086265e0))
* **mobile:** dismiss the local network notice per server ([#3764](https://github.com/Heey-Global/verity/issues/3764)) ([1f4b699](https://github.com/Heey-Global/verity/commit/1f4b699a95703d36db3d18e6e8322c7a0ed12e52))
* **storage:** protect checkout ownership and require explicit approval for verified retirement ([#3735](https://github.com/Heey-Global/verity/issues/3735)) ([014e3ff](https://github.com/Heey-Global/verity/commit/014e3ffd704bd24f797f899926042df7d424f875))

## [1.103.6](https://github.com/Heey-Global/verity/compare/mobile-v1.103.5...mobile-v1.103.6) (2026-12-25)


### Features

* **backup:** start a one-time backup and show retry and storage status ([#3727](https://github.com/Heey-Global/verity/issues/3727)) ([16eeca9](https://github.com/Heey-Global/verity/commit/16eeca9b19b4db5d119fb29fad56cffb51fe1c9c))

## [1.103.5](https://github.com/Heey-Global/verity/compare/mobile-v1.103.4...mobile-v1.103.5) (2026-12-25)


### Bug Fixes

* **backup:** report why scheduled and pre-update captures fail ([#3712](https://github.com/Heey-Global/verity/issues/3712)) ([054b2f5](https://github.com/Heey-Global/verity/commit/054b2f5aa7df7f39d862262538b4a7131e7e4866))
* **deps:** update dependency @agentclientprotocol/claude-agent-acp to v0.119.0 ([#3719](https://github.com/Heey-Global/verity/issues/3719)) ([ba5daec](https://github.com/Heey-Global/verity/commit/ba5daecf95fe315e5bbe12b42c4cb8876eb2c91a))
* **deps:** update dependency @fastify/rate-limit to v11.3.1 ([#3716](https://github.com/Heey-Global/verity/issues/3716)) ([78a5fe5](https://github.com/Heey-Global/verity/commit/78a5fe5b49cbd6ae00bd41b5bb9d0a337be32974))
* **deps:** update dependency expo-server-sdk to v8.1.0 ([#3720](https://github.com/Heey-Global/verity/issues/3720)) ([26762d5](https://github.com/Heey-Global/verity/commit/26762d5a963a88430b97a23d9ec6e2f879a6585e))
* **deps:** update dependency minimatch to v11.0.21 ([#3717](https://github.com/Heey-Global/verity/issues/3717)) ([b93a287](https://github.com/Heey-Global/verity/commit/b93a287c9023d3dc034d67ea82d352051d041daf))

## [1.103.4](https://github.com/Heey-Global/verity/compare/mobile-v1.103.3...mobile-v1.103.4) (2026-12-24)


### Bug Fixes

* call the project container a sandbox in user-facing text ([#3703](https://github.com/Heey-Global/verity/issues/3703)) ([37997a6](https://github.com/Heey-Global/verity/commit/37997a64e526cfaee01b2915788a00e8482050b1))
* **deps:** update dependency age-encryption to v0.4.0 ([#3695](https://github.com/Heey-Global/verity/issues/3695)) ([e7e91e5](https://github.com/Heey-Global/verity/commit/e7e91e5a9f7fc0a069de29aac06f5813aabf2ca8))
* **mobile:** name the shared secrets on a folded card and show its approval id ([#3702](https://github.com/Heey-Global/verity/issues/3702)) ([f1c0ac1](https://github.com/Heey-Global/verity/commit/f1c0ac1671b7677fa8c0b00e736daaffadf89fba))

## [1.103.3](https://github.com/Heey-Global/verity/compare/mobile-v1.103.2...mobile-v1.103.3) (2026-12-23)


### Features

* **models:** add Claude Opus 5.6 and Claude Sonnet 5.6 ([#3690](https://github.com/Heey-Global/verity/issues/3690)) ([9d5856e](https://github.com/Heey-Global/verity/commit/9d5856e279353657d97b61bc819dfffb39ebfb11))


### Bug Fixes

* **agent:** cover public forms and inapplicable items in the go-live check ([#3685](https://github.com/Heey-Global/verity/issues/3685)) ([4f8d1f2](https://github.com/Heey-Global/verity/commit/4f8d1f23b86aac3c2e6a1485bf6ecac9bc46861f))
* **deps:** update dependency @noble/hashes to v2.5.1 ([#3670](https://github.com/Heey-Global/verity/issues/3670)) ([341dd40](https://github.com/Heey-Global/verity/commit/341dd402339b4461f3d80592e71566143f2e1f5c))
* **mobile:** center the merge button in the pull request strip ([#3687](https://github.com/Heey-Global/verity/issues/3687)) ([30edecb](https://github.com/Heey-Global/verity/commit/30edecb97641c23ea8c912f301d15bdc0e072a16))

## [1.103.2](https://github.com/Heey-Global/verity/compare/mobile-v1.103.1...mobile-v1.103.2) (2026-12-23)


### Features

* **agent:** add go-live check Skill ([#3676](https://github.com/Heey-Global/verity/issues/3676)) ([5a055eb](https://github.com/Heey-Global/verity/commit/5a055ebd6df35ab792fce257962ac1eba3ebfcdf))
* dev-server start cards answer Deny, Allow once and Allow for this session ([#3678](https://github.com/Heey-Global/verity/issues/3678)) ([51587ef](https://github.com/Heey-Global/verity/commit/51587ef55a741d68b4f921ee39f37fdb2d32f39d))
* keep mockups in the plan and start the code from their review ([#3650](https://github.com/Heey-Global/verity/issues/3650)) ([f03c177](https://github.com/Heey-Global/verity/commit/f03c17757581682e5069481241b7308baf8746ca))
* **mobile:** unfold the session progress bar to each step's details ([#3675](https://github.com/Heey-Global/verity/issues/3675)) ([052a292](https://github.com/Heey-Global/verity/commit/052a2929e4231015e07a58b7b66c548308c01fd2))
* one access decision bar for secrets, Docker and network requests ([#3658](https://github.com/Heey-Global/verity/issues/3658)) ([a75a93a](https://github.com/Heey-Global/verity/commit/a75a93a8edf9b333f1c058b76eeb1214348e7bc1))
* **review:** show a missing review before merging ([#3659](https://github.com/Heey-Global/verity/issues/3659)) ([26250bf](https://github.com/Heey-Global/verity/commit/26250bff68255fc2be0fecd8633709ba762225c9))
* **sandbox:** show update progress and protect running replacements ([#3649](https://github.com/Heey-Global/verity/issues/3649)) ([d0bae69](https://github.com/Heey-Global/verity/commit/d0bae69ab81760460a9647752c6c963b5322c729))


### Bug Fixes

* **assistant:** show handoff destination and delivery status ([#3653](https://github.com/Heey-Global/verity/issues/3653)) ([a08adaf](https://github.com/Heey-Global/verity/commit/a08adafabed2abe7a0e4e18866e7f39d4a5a1358))
* **control:** use session model selection and provider accounts ([#3655](https://github.com/Heey-Global/verity/issues/3655)) ([08ead15](https://github.com/Heey-Global/verity/commit/08ead15de24e491c9dd916caf3e32cb4341fa87b))
* **deps:** update dependency @noble/curves to v2.5.1 ([#3666](https://github.com/Heey-Global/verity/issues/3666)) ([7c8bec2](https://github.com/Heey-Global/verity/commit/7c8bec2ce7614dab478ffa5420c566461051fb99))
* **deps:** update dependency minimatch to v11.0.19 ([#3608](https://github.com/Heey-Global/verity/issues/3608)) ([9058fe2](https://github.com/Heey-Global/verity/commit/9058fe227d20bdf5eec8eb29f6dfcca398905df6))
* **deps:** update dependency ws to v8.23.4 ([#3667](https://github.com/Heey-Global/verity/issues/3667)) ([fc249dd](https://github.com/Heey-Global/verity/commit/fc249dd9b7cbacb7337b3a4f15853f2d5568a216))
* **mobile:** clarify pull request progress colors ([#3660](https://github.com/Heey-Global/verity/issues/3660)) ([5865820](https://github.com/Heey-Global/verity/commit/5865820de039718093154c442a49e3d2eda2346c))
* **mobile:** hide secondary plan actions when collapsed ([#3673](https://github.com/Heey-Global/verity/issues/3673)) ([268964d](https://github.com/Heey-Global/verity/commit/268964d43e0e4535bef31c8ee3e09cad1aadb83f))
* **mobile:** resolve SVG selectors with patched domutils ([#3679](https://github.com/Heey-Global/verity/issues/3679)) ([a83699d](https://github.com/Heey-Global/verity/commit/a83699d0203b6f35166cfe02664434d45e55bd54))
* **mobile:** show a loading state and prioritize the mockup screen in view ([#3677](https://github.com/Heey-Global/verity/issues/3677)) ([ada0dfc](https://github.com/Heey-Global/verity/commit/ada0dfc463a76dea26884683ae23b117a867d6d4))
* **mobile:** treat a merge without an answer from Core as unconfirmed ([#3674](https://github.com/Heey-Global/verity/issues/3674)) ([bbeb670](https://github.com/Heey-Global/verity/commit/bbeb6706526f1bedd58c8d06919fb8581d1870fc))
* **server:** refuse late Implement plan taps and let the agent skip a plan's mockups ([#3656](https://github.com/Heey-Global/verity/issues/3656)) ([eee4da1](https://github.com/Heey-Global/verity/commit/eee4da10f20033e127fc710cc341a352013cd78a))

## [1.103.1](https://github.com/Heey-Global/verity/compare/mobile-v1.103.0...mobile-v1.103.1) (2026-12-21)


### Bug Fixes

* **server:** apply built sandbox images instead of re-queuing and deferring them ([#3631](https://github.com/Heey-Global/verity/issues/3631)) ([52fdf6c](https://github.com/Heey-Global/verity/commit/52fdf6c1d96f0e98bcffc77f99627567f4403c3c))

## [1.102.6](https://github.com/Heey-Global/verity/compare/mobile-v1.102.5...mobile-v1.102.6) (2026-12-21)


### Features

* **mobile:** show session progress in one bar above the composer ([#3598](https://github.com/Heey-Global/verity/issues/3598)) ([9ff31af](https://github.com/Heey-Global/verity/commit/9ff31afc3e011c6e02521bd6a5fe8a97c5ae9682))
* **mobile:** show the server code review and decide it with Face ID ([#3616](https://github.com/Heey-Global/verity/issues/3616)) ([a170b2c](https://github.com/Heey-Global/verity/commit/a170b2c870b80161fea4eb5bbc68ed60eaa39999))
* **server:** let a person decide a code review that waits for them ([#3613](https://github.com/Heey-Global/verity/issues/3613)) ([ee9a854](https://github.com/Heey-Global/verity/commit/ee9a8543d47465570da8669fde7076ac58d87875))


### Bug Fixes

* **assistant:** keep handoff approvals in the Verity panel ([#3597](https://github.com/Heey-Global/verity/issues/3597)) ([fffe3d3](https://github.com/Heey-Global/verity/commit/fffe3d35e680990d40182789d2f5aa22975bcede))
* **deps:** update agent clis ([#3566](https://github.com/Heey-Global/verity/issues/3566)) ([6650e2e](https://github.com/Heey-Global/verity/commit/6650e2eebfcd528427e16ebc4a6c8e004e015417))
* **deps:** update agent clis ([#3590](https://github.com/Heey-Global/verity/issues/3590)) ([480c88a](https://github.com/Heey-Global/verity/commit/480c88aa614e4ccbd58715287653ce8ac5efb465))
* **deps:** update agent clis ([#3606](https://github.com/Heey-Global/verity/issues/3606)) ([fd78b65](https://github.com/Heey-Global/verity/commit/fd78b65d91608ec503cba81e3a49a5dfa752a671))
* **deps:** update dependency @devcontainers/cli to v0.93.0 ([#3592](https://github.com/Heey-Global/verity/issues/3592)) ([938f0c0](https://github.com/Heey-Global/verity/commit/938f0c09f1d9039290489b3b4104ca5cd4c011eb))
* **deps:** update dependency @modelcontextprotocol/ext-apps to v2.2.0 ([#3593](https://github.com/Heey-Global/verity/issues/3593)) ([f80bf52](https://github.com/Heey-Global/verity/commit/f80bf5244445845f86aa547496dca114e29f22d3))
* **deps:** update dependency kysely to v0.29.10 ([#3607](https://github.com/Heey-Global/verity/issues/3607)) ([d78f138](https://github.com/Heey-Global/verity/commit/d78f13876d6aeee553bd849c21151e68923c2ffc))
* **deps:** update dependency sanitize-html to v2.19.0 ([#3594](https://github.com/Heey-Global/verity/issues/3594)) ([016874d](https://github.com/Heey-Global/verity/commit/016874da49bf30c73076180f5a002284dc29c76b))
* **deps:** update dependency ws to v8.23.3 ([#3591](https://github.com/Heey-Global/verity/issues/3591)) ([39ff750](https://github.com/Heey-Global/verity/commit/39ff750c11add79cb9126e6abd5022c823bf4d46))
* **mobile:** leave server updates to the connection bar in sessions ([#3572](https://github.com/Heey-Global/verity/issues/3572)) ([bebfdb2](https://github.com/Heey-Global/verity/commit/bebfdb20298095d87f523dd61315bb0910a054f5))
* **mobile:** move plan tools below the plan content ([#3573](https://github.com/Heey-Global/verity/issues/3573)) ([d1c31b6](https://github.com/Heey-Global/verity/commit/d1c31b6390f004a54530a98e0b30d59debcb524e))
* **mobile:** show retryable pull request merge errors ([#3615](https://github.com/Heey-Global/verity/issues/3615)) ([ee2ebc1](https://github.com/Heey-Global/verity/commit/ee2ebc1601f3b813f699c1671861c5a49b2cf753))
* **projects:** delete projects for good, with their knowledge and data ([#3569](https://github.com/Heey-Global/verity/issues/3569)) ([72f7cfa](https://github.com/Heey-Global/verity/commit/72f7cfaf249d778c8ab98a3ed1a8eb42784e379b))

## [1.102.5](https://github.com/Heey-Global/verity/compare/mobile-v1.102.4...mobile-v1.102.5) (2026-12-19)


### Features

* **devices:** recognise a re-paired installation and lapse unused pairings ([#3543](https://github.com/Heey-Global/verity/issues/3543)) ([c6b359c](https://github.com/Heey-Global/verity/commit/c6b359c4debae60bd7bb19aae2fa8e1da0f2942c))
* **knowledge:** protect Wiki records, resolve conflicts in the app and keep maintenance running ([#3557](https://github.com/Heey-Global/verity/issues/3557)) ([642310a](https://github.com/Heey-Global/verity/commit/642310aed753b8e5f6bd177d6f3b4e4f787615f9))
* **knowledge:** search project knowledge and cite sources in agents, the assistant and live meetings ([#3558](https://github.com/Heey-Global/verity/issues/3558)) ([d9816c1](https://github.com/Heey-Global/verity/commit/d9816c152386f960c89e5cf44033bff37eeeebcd))


### Bug Fixes

* **auth:** keep valid device tokens and stop duplicate device entries ([#3542](https://github.com/Heey-Global/verity/issues/3542)) ([0d4a5f3](https://github.com/Heey-Global/verity/commit/0d4a5f37d727275658f46f62d478f3e2d7d99939))
* **deps:** update dependency fastify to v5.12.10 ([#3564](https://github.com/Heey-Global/verity/issues/3564)) ([55c7341](https://github.com/Heey-Global/verity/commit/55c7341eaa133b0d118534332b857f142748c68b))
* **deps:** update dependency sigstore to v5.0.3 ([#3565](https://github.com/Heey-Global/verity/issues/3565)) ([e36e7af](https://github.com/Heey-Global/verity/commit/e36e7afa23842920bff7ed17272830bf48c62eff))
* **knowledge:** transcribe chat images on managed installs, keep binaries out of the Wiki and retire the database library routes ([#3560](https://github.com/Heey-Global/verity/issues/3560)) ([e5bb319](https://github.com/Heey-Global/verity/commit/e5bb3192d42c4e429526a479d4b91dea62d250eb))
* **meetings:** report a refused knowledge binding and keep waiting for an unsynced meeting ([#3559](https://github.com/Heey-Global/verity/issues/3559)) ([79fcc9d](https://github.com/Heey-Global/verity/commit/79fcc9d12f2c3b2779bc791aee0e527cfa2afd45))

## [1.102.4](https://github.com/Heey-Global/verity/compare/mobile-v1.102.3...mobile-v1.102.4) (2026-12-17)


### Bug Fixes

* **deps:** update dependency @modelcontextprotocol/ext-apps to v2.1.0 ([#3530](https://github.com/Heey-Global/verity/issues/3530)) ([f79785f](https://github.com/Heey-Global/verity/commit/f79785faf94dbc13b9311436a0d3f2bb7fb8725c))
* **mobile:** give session coordination details the full card width ([#3533](https://github.com/Heey-Global/verity/issues/3533)) ([053a6f1](https://github.com/Heey-Global/verity/commit/053a6f129b22df9363b7876b185c9e8ea66bbebe))

## [1.102.3](https://github.com/Heey-Global/verity/compare/mobile-v1.102.2...mobile-v1.102.3) (2026-12-16)


### Bug Fixes

* **mobile:** keep approval titles readable and actions visible ([#3524](https://github.com/Heey-Global/verity/issues/3524)) ([d482f3d](https://github.com/Heey-Global/verity/commit/d482f3d3030a1d32e3501bbb010f07733c744420))

## [1.102.2](https://github.com/Heey-Global/verity/compare/mobile-v1.102.1...mobile-v1.102.2) (2026-12-16)


### Features

* **mobile:** one readable approval card for every request ([#3507](https://github.com/Heey-Global/verity/issues/3507)) ([06cf700](https://github.com/Heey-Global/verity/commit/06cf700b227c24dade512768719e13c3994f36e5))
* **network:** approve sandbox destinations and resume sessions ([#3497](https://github.com/Heey-Global/verity/issues/3497)) ([41d043e](https://github.com/Heey-Global/verity/commit/41d043ed488885e53e55301106bdf1920f7ed7f1))
* **sessions:** inherit linked models and make plans easier to read and copy ([#3517](https://github.com/Heey-Global/verity/issues/3517)) ([30a1771](https://github.com/Heey-Global/verity/commit/30a1771fb7715025221c50e0b8c74428dd31f55b))


### Bug Fixes

* **deps:** update dependency @fastify/compress to v9.4.2 ([#3516](https://github.com/Heey-Global/verity/issues/3516)) ([fd3d525](https://github.com/Heey-Global/verity/commit/fd3d5253accc0f3af752467b18e98376cb96cc2f))
* **deps:** update dependency minimatch to v11.0.13 ([#3515](https://github.com/Heey-Global/verity/issues/3515)) ([41f9545](https://github.com/Heey-Global/verity/commit/41f9545869e40661725a12857548b33a293f6fb7))
* **mobile:** clarify credential access and unify approval cards ([#3518](https://github.com/Heey-Global/verity/issues/3518)) ([ff6b647](https://github.com/Heey-Global/verity/commit/ff6b647c0bee884272e374db465f2d8fc8593d04))
* **mobile:** keep the ExitPlanMode warning when its input is not summarised ([#3511](https://github.com/Heey-Global/verity/issues/3511)) ([2e32a12](https://github.com/Heey-Global/verity/commit/2e32a126f417bb7b3eda10c26eed7d36df9710dd))
* **mobile:** say that "Allow for now" covers the whole project ([#3513](https://github.com/Heey-Global/verity/issues/3513)) ([e7912d9](https://github.com/Heey-Global/verity/commit/e7912d9720a5d441d23a632752da4cbc08d1d38c))
* **storage:** reclaim under low disk and name the cause of refused rebuilds ([#3512](https://github.com/Heey-Global/verity/issues/3512)) ([aca47a5](https://github.com/Heey-Global/verity/commit/aca47a58adebe1eac1ca20962be03dd21709f83e))

## [1.102.1](https://github.com/Heey-Global/verity/compare/mobile-v1.102.0...mobile-v1.102.1) (2026-12-15)


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v2.15.0 ([#3502](https://github.com/Heey-Global/verity/issues/3502)) ([6dc6fb6](https://github.com/Heey-Global/verity/commit/6dc6fb6b2264a2975c66ea628133eaad7b9ae99a))
* **deps:** update dependency fastify to v5.12.9 ([#3500](https://github.com/Heey-Global/verity/issues/3500)) ([8fc6b9e](https://github.com/Heey-Global/verity/commit/8fc6b9e3ba229f34442459195cf9e773bc1e8049))
* **storage:** admit builds and dependency installs for measured growth ([#3499](https://github.com/Heey-Global/verity/issues/3499)) ([2e90a9d](https://github.com/Heey-Global/verity/commit/2e90a9d8567566f87d2eb2bbe1d4f602797d9f9e))

## [1.101.2](https://github.com/Heey-Global/verity/compare/mobile-v1.101.1...mobile-v1.101.2) (2026-12-14)


### Bug Fixes

* **chat:** open file links directly ([#3489](https://github.com/Heey-Global/verity/issues/3489)) ([63b044b](https://github.com/Heey-Global/verity/commit/63b044ba9d2d14e1aff9575d46f0968f2edc57dd))
* **deps:** update agent clis ([#3481](https://github.com/Heey-Global/verity/issues/3481)) ([9c0d46f](https://github.com/Heey-Global/verity/commit/9c0d46f18957a34b8d1a2e5cd632b27c11c9d3a7))
* **egress:** classify direct refresh failures in the host journal ([#3488](https://github.com/Heey-Global/verity/issues/3488)) ([9eef305](https://github.com/Heey-Global/verity/commit/9eef30545defb7dc38d4d0179de4d8fb87b4c01e))
* **mobile:** render links in bold Markdown text ([#3485](https://github.com/Heey-Global/verity/issues/3485)) ([82cf27d](https://github.com/Heey-Global/verity/commit/82cf27d5e1b88ae74cb98e59072e2e9496d922b4))
* **mobile:** start project sessions in the split pane on wide screens ([#3487](https://github.com/Heey-Global/verity/issues/3487)) ([7ad617b](https://github.com/Heey-Global/verity/commit/7ad617bd69ef4ab4c26cb6b51261d0b4722b7bac))
* **mobile:** synchronize pull request merge status ([#3490](https://github.com/Heey-Global/verity/issues/3490)) ([46bc6b0](https://github.com/Heey-Global/verity/commit/46bc6b0bc13f0bc2ff52971a04780e3f3ea56a6f))

## [1.101.1](https://github.com/Heey-Global/verity/compare/mobile-v1.101.0...mobile-v1.101.1) (2026-12-13)


### Features

* **mobile:** approve protected secrets with Face ID ([#3459](https://github.com/Heey-Global/verity/issues/3459)) ([a81921e](https://github.com/Heey-Global/verity/commit/a81921e70922cfe511f7e8202ed1e6d3d7021c25))
* **mobile:** catch tokens pasted into a meeting's notes and questions ([#3474](https://github.com/Heey-Global/verity/issues/3474)) ([3e2e8b0](https://github.com/Heey-Global/verity/commit/3e2e8b045979fd746e5d4a1304ef35ee92cc0586))
* **mobile:** catch tokens pasted into the chat before the agent sees them ([#3472](https://github.com/Heey-Global/verity/issues/3472)) ([fb9a411](https://github.com/Heey-Global/verity/commit/fb9a4111fa219471616327d46c7d0fffd9456681))
* **mobile:** stop and resume a project's secrets from the app ([#3470](https://github.com/Heey-Global/verity/issues/3470)) ([797af9c](https://github.com/Heey-Global/verity/commit/797af9c5d2a09628b6eacc7116ff36202bf116b2))
* **opencode:** choose models per provider in one unified OpenCode flow ([#3461](https://github.com/Heey-Global/verity/issues/3461)) ([1c7ab79](https://github.com/Heey-Global/verity/commit/1c7ab794bc7ac216c63861bae8822560f5c88a8c))
* **safe:** set up a trap secret per project and trip it on the attempt ([#3471](https://github.com/Heey-Global/verity/issues/3471)) ([5db8fd5](https://github.com/Heey-Global/verity/commit/5db8fd51c0f77f2f0c897f8a450cfc7a331d2850))
* switch on secret protection and replace protected values with Face ID ([#3462](https://github.com/Heey-Global/verity/issues/3462)) ([b39dcd8](https://github.com/Heey-Global/verity/commit/b39dcd84b35f47856af33ed3613df4f20512c28d))


### Bug Fixes

* **deps:** update agent clis ([#3469](https://github.com/Heey-Global/verity/issues/3469)) ([4337fa7](https://github.com/Heey-Global/verity/commit/4337fa71dc4917c5a1e07df77d8fb31680fa5bf3))
* **deps:** update dependency @expo-google-fonts/inter to v0.4.3 ([#3465](https://github.com/Heey-Global/verity/issues/3465)) ([6b9b66f](https://github.com/Heey-Global/verity/commit/6b9b66f5d0182599160c2421a83782b4025d2590))
* **deps:** update dependency sigstore to v5.0.2 ([#3466](https://github.com/Heey-Global/verity/issues/3466)) ([0f46b8a](https://github.com/Heey-Global/verity/commit/0f46b8ab9e20f19c5b7dc007496603f9f37bfb1e))
* **deps:** update dependency ws to v8.23.2 ([#3467](https://github.com/Heey-Global/verity/issues/3467)) ([fe3f24a](https://github.com/Heey-Global/verity/commit/fe3f24a2cc0d644554c7c25af9c53669f08f42d0))

## [1.100.4](https://github.com/Heey-Global/verity/compare/mobile-v1.100.3...mobile-v1.100.4) (2026-12-10)


### Features

* **secret-contracts:** describe device-signed approvals (ADR 0038) ([#3399](https://github.com/Heey-Global/verity/issues/3399)) ([ddd73f4](https://github.com/Heey-Global/verity/commit/ddd73f4218abb1ce481d07968ecd12330202bb1e))

## [1.100.3](https://github.com/Heey-Global/verity/compare/mobile-v1.100.2...mobile-v1.100.3) (2026-12-09)


### Features

* **mobile:** show how secrets reach a program and confirm plaintext explicitly ([#3391](https://github.com/Heey-Global/verity/issues/3391)) ([ef96164](https://github.com/Heey-Global/verity/commit/ef96164ddfcaa3842fcea9492dcb99709019ec7f))
* **vault:** hybrid post-quantum key establishment for backups and Safe imports ([#3378](https://github.com/Heey-Global/verity/issues/3378)) ([2ea494a](https://github.com/Heey-Global/verity/commit/2ea494ab7f4d60c7fc3cf7c2213462eb3bcbde08))


### Bug Fixes

* **egress:** re-assess the host automatically after native package drift ([#3386](https://github.com/Heey-Global/verity/issues/3386)) ([5f8b870](https://github.com/Heey-Global/verity/commit/5f8b8700fe9ac33b4a5517bd0b6d87fa41911469))
* **opencode:** read session Wiki files through Verity ([#3383](https://github.com/Heey-Global/verity/issues/3383)) ([c789c3a](https://github.com/Heey-Global/verity/commit/c789c3adeb836a75d327e470e7b5fc39b1853b86))

## [1.100.2](https://github.com/Heey-Global/verity/compare/mobile-v1.100.1...mobile-v1.100.2) (2026-12-09)


### Features

* **secrets:** destinations for project secrets, enforced for brokered HTTP (ADR 0036) ([#3357](https://github.com/Heey-Global/verity/issues/3357)) ([5fec15c](https://github.com/Heey-Global/verity/commit/5fec15ce958b11ca483964d1fba1c274e1920c83))


### Bug Fixes

* **deps:** update agent clis ([#3361](https://github.com/Heey-Global/verity/issues/3361)) ([ba9a9c1](https://github.com/Heey-Global/verity/commit/ba9a9c1d5c87d50943bd177bd353934a615d8c6e))
* **deps:** update dependency @devcontainers/cli to v0.92.0 ([#3362](https://github.com/Heey-Global/verity/issues/3362)) ([22b2659](https://github.com/Heey-Global/verity/commit/22b26592b8f37617a5276d4ef399f45b8a6cdd6d))

## [1.100.1](https://github.com/Heey-Global/verity/compare/mobile-v1.100.0...mobile-v1.100.1) (2026-12-07)


### Features

* **mobile:** add the verity_docker approval card and a session allowance for reads ([#3347](https://github.com/Heey-Global/verity/issues/3347)) ([0d81370](https://github.com/Heey-Global/verity/commit/0d81370e95449a7186e8c249636c3cf324d978be))
* **mobile:** manage secrets stored in Verity with on-device encryption ([#3326](https://github.com/Heey-Global/verity/issues/3326)) ([dfe82b5](https://github.com/Heey-Global/verity/commit/dfe82b53f738583095f7215d745f5cddc7aeb5cf))
* **security:** sign preview connector images and expose update digests ([#3334](https://github.com/Heey-Global/verity/issues/3334)) ([514a4f6](https://github.com/Heey-Global/verity/commit/514a4f68158a41c3731abec25396d64c7ba7bb19))
* **vault:** escrow the Safe master key for the backup recovery key ([#3329](https://github.com/Heey-Global/verity/issues/3329)) ([e017d1a](https://github.com/Heey-Global/verity/commit/e017d1abd11d51d28ebcbad2c9de7ec348708f3b))


### Bug Fixes

* **deps:** update agent clis ([#3321](https://github.com/Heey-Global/verity/issues/3321)) ([4572b96](https://github.com/Heey-Global/verity/commit/4572b96948385de3b3c426e233ad80ff7e1cd79b))
* **deps:** update agent clis ([#3344](https://github.com/Heey-Global/verity/issues/3344)) ([1a0c3cb](https://github.com/Heey-Global/verity/commit/1a0c3cb35d666fe9f358d67937a00ed23e9701a9))
* **deps:** update dependency @agentclientprotocol/sdk to v2.12.1 ([#3343](https://github.com/Heey-Global/verity/issues/3343)) ([108f29f](https://github.com/Heey-Global/verity/commit/108f29f16ec099b57a953b1cca44855760e8f8f2))
* **mobile:** avoid calling animated refs on the UI runtime ([#3328](https://github.com/Heey-Global/verity/issues/3328)) ([1b9f23f](https://github.com/Heey-Global/verity/commit/1b9f23f27755086fe581e899711399c5ec32b750))

## [1.99.7](https://github.com/Heey-Global/verity/compare/mobile-v1.99.6...mobile-v1.99.7) (2026-12-05)


### Features

* **accounts:** share one OpenCode provider key with selected members ([#3298](https://github.com/Heey-Global/verity/issues/3298)) ([f5f4945](https://github.com/Heey-Global/verity/commit/f5f49450d45ce5c83514ce62c7f615e6c3e40e2a))
* **accounts:** show when an AI account's sign-in expired ([#3282](https://github.com/Heey-Global/verity/issues/3282)) ([7c74e77](https://github.com/Heey-Global/verity/commit/7c74e77229653d1043b03d350ea46d67803105ac))
* **self-update:** back up before a PostgreSQL major upgrade and compare row content ([#3304](https://github.com/Heey-Global/verity/issues/3304)) ([c3bad8b](https://github.com/Heey-Global/verity/commit/c3bad8b9a08d371de8d8d85d9cd408f673724fcf))
* **self-update:** show the database and guide PostgreSQL major upgrades in the app ([#3297](https://github.com/Heey-Global/verity/issues/3297)) ([c83b383](https://github.com/Heey-Global/verity/commit/c83b383413cf3f4874cf94df090403a80bb8fafe))
* **server:** let agents use secrets stored in Verity ([#3306](https://github.com/Heey-Global/verity/issues/3306)) ([0b1bfd0](https://github.com/Heey-Global/verity/commit/0b1bfd07aa75d2c868075098b247428a90606890))


### Bug Fixes

* **deps:** lift the minimatch override to the patched 11.0.10 ([#3311](https://github.com/Heey-Global/verity/issues/3311)) ([e2220df](https://github.com/Heey-Global/verity/commit/e2220df83110b33ec80baab0ea1e09643d5aa1e2))
* **deps:** update agent clis ([#3293](https://github.com/Heey-Global/verity/issues/3293)) ([5ed83e5](https://github.com/Heey-Global/verity/commit/5ed83e549184596d66bd11ff1b9e455bf5f20f81))
* **deps:** update dependency @fastify/websocket to v11.3.8 ([#3291](https://github.com/Heey-Global/verity/issues/3291)) ([556a5c8](https://github.com/Heey-Global/verity/commit/556a5c863b717b9d23f20f8dd7db51f2687dd22e))
* **mobile:** restore settings row dividers ([#3283](https://github.com/Heey-Global/verity/issues/3283)) ([598e367](https://github.com/Heey-Global/verity/commit/598e36743bde32fb11d0f74aacb423362d54ea97))

## [1.99.6](https://github.com/Heey-Global/verity/compare/mobile-v1.99.5...mobile-v1.99.6) (2026-12-04)


### Features

* **accounts:** tell unnamed AI accounts apart and return a session to the default ([#3276](https://github.com/Heey-Global/verity/issues/3276)) ([d2266f3](https://github.com/Heey-Global/verity/commit/d2266f310dc3a121d90c78e4f769869748020b63))
* **vault:** deliver brokered HTTP requests from the Secret Safe service ([#3264](https://github.com/Heey-Global/verity/issues/3264)) ([e172884](https://github.com/Heey-Global/verity/commit/e1728842cd99c06ebb626b2d87e701e95c4aa81c))


### Bug Fixes

* **accounts:** keep a person's chosen AI account across switches ([#3268](https://github.com/Heey-Global/verity/issues/3268)) ([05a861d](https://github.com/Heey-Global/verity/commit/05a861dd5593dcc4ee5e75427e96b3042dde390d))

## [1.99.5](https://github.com/Heey-Global/verity/compare/mobile-v1.99.4...mobile-v1.99.5) (2026-12-04)


### Features

* **accounts:** manage several and managed AI accounts in the app ([#3263](https://github.com/Heey-Global/verity/issues/3263)) ([64e3fe4](https://github.com/Heey-Global/verity/commit/64e3fe46ae25c73900a21542c73d215b2d8ce7e2))
* **accounts:** managed AI accounts assigned by an administrator, and given with invitations ([#3253](https://github.com/Heey-Global/verity/issues/3253)) ([aad6b00](https://github.com/Heey-Global/verity/commit/aad6b00347cfd59694a829ac4ba5fca79e98ffb7))

## [1.99.4](https://github.com/Heey-Global/verity/compare/mobile-v1.99.3...mobile-v1.99.4) (2026-12-04)


### Features

* **accounts:** several AI accounts per person, chosen per session ([#3248](https://github.com/Heey-Global/verity/issues/3248)) ([ecc76ce](https://github.com/Heey-Global/verity/commit/ecc76ceff1f149d461ea005c2dc6ce1cb04bda9c))


### Bug Fixes

* **auth:** show the Claude sign-in link again and reap stalled login processes ([#3247](https://github.com/Heey-Global/verity/issues/3247)) ([0de1730](https://github.com/Heey-Global/verity/commit/0de1730e85caed0c649296148baad4c72e19ea39))

## [1.99.3](https://github.com/Heey-Global/verity/compare/mobile-v1.99.2...mobile-v1.99.3) (2026-12-04)


### Features

* **sessions:** let a session's issue link end, change or be removed ([#3241](https://github.com/Heey-Global/verity/issues/3241)) ([cc083cc](https://github.com/Heey-Global/verity/commit/cc083cc88a4801242a8b84037c5d20119e9021b9))


### Bug Fixes

* **mobile:** draw every section heading in the grey label style ([#3243](https://github.com/Heey-Global/verity/issues/3243)) ([c1a18ff](https://github.com/Heey-Global/verity/commit/c1a18ff9b4d0cd30f9a695fb9b06d21944ce3baf))
* **mobile:** reduce overview renders during live catch-up ([#3244](https://github.com/Heey-Global/verity/issues/3244)) ([ec297d7](https://github.com/Heey-Global/verity/commit/ec297d76f904d5d3e9c55aa8dd1afe255aa59e18))
* **qa:** let the server's answer replace a just-started fix, and drop dropped tasks ([#3237](https://github.com/Heey-Global/verity/issues/3237)) ([c7cd07a](https://github.com/Heey-Global/verity/commit/c7cd07a858e65cb359f848e1a8688dd5376d1db6))

## [1.99.2](https://github.com/Heey-Global/verity/compare/mobile-v1.99.1...mobile-v1.99.2) (2026-12-04)


### Features

* **qa:** start a fix session from "Where time is lost" ([#3231](https://github.com/Heey-Global/verity/issues/3231)) ([d3aa8a1](https://github.com/Heey-Global/verity/commit/d3aa8a199aace494cc96964a11e51cd0e7de7f16))


### Bug Fixes

* **deps:** update dependency minimatch to v11.0.10 ([#3234](https://github.com/Heey-Global/verity/issues/3234)) ([197e47b](https://github.com/Heey-Global/verity/commit/197e47b8d95578975619eb8921849811a311f62a))

## [1.99.1](https://github.com/Heey-Global/verity/compare/mobile-v1.99.0...mobile-v1.99.1) (2026-12-03)


### Features

* keep favorites and overview order per person ([#3220](https://github.com/Heey-Global/verity/issues/3220)) ([204e3ab](https://github.com/Heey-Global/verity/commit/204e3ab84b53f802f9e857e62b3106d5762b7cde))
* **network-shares:** stream workspace transfers and verified recursive deletion ([#3224](https://github.com/Heey-Global/verity/issues/3224)) ([b079ba7](https://github.com/Heey-Global/verity/commit/b079ba79244c453cc84c708d4cd14bb735e0a030))
* offer project screens by the viewer's project rights ([#3228](https://github.com/Heey-Global/verity/issues/3228)) ([b938a58](https://github.com/Heey-Global/verity/commit/b938a5861da8276c6e2a7b89814f676d41370f4a))


### Bug Fixes

* **mcp-apps:** run app actions without approval and keep the card result ([#3223](https://github.com/Heey-Global/verity/issues/3223)) ([041232a](https://github.com/Heey-Global/verity/commit/041232a316692cea39cb6623fc79584588fdc01e))

## [1.98.2](https://github.com/Heey-Global/verity/compare/mobile-v1.98.1...mobile-v1.98.2) (2026-12-02)


### Features

* **qa:** name where CI time is lost, with a task for each ([#3187](https://github.com/Heey-Global/verity/issues/3187)) ([d0ba572](https://github.com/Heey-Global/verity/commit/d0ba5727604c86434b5f902ce92bcddf64833f43))

## [1.98.1](https://github.com/Heey-Global/verity/compare/mobile-v1.98.0...mobile-v1.98.1) (2026-12-02)


### Features

* **drive:** transfer binary files through session workspaces ([#3178](https://github.com/Heey-Global/verity/issues/3178)) ([e319df9](https://github.com/Heey-Global/verity/commit/e319df979cd61cc8245e0178e1826483638f2af0))
* **qa:** list cases in progress and their history instead of QA's steps ([#3175](https://github.com/Heey-Global/verity/issues/3175)) ([47e4bde](https://github.com/Heey-Global/verity/commit/47e4bde8d8e203543ccf09f3652bd56ade69b572))
* **qa:** repair each case in one session named after it ([#3173](https://github.com/Heey-Global/verity/issues/3173)) ([11c42cb](https://github.com/Heey-Global/verity/commit/11c42cb9accc112fd5e897b9a2dbafd69d8732dc))
* **qa:** show the weekly numbers on the QA page ([#3183](https://github.com/Heey-Global/verity/issues/3183)) ([3e7596d](https://github.com/Heey-Global/verity/commit/3e7596d695bfdb9de64c665651ceb78ff972c2c6))
* show invited members only what their project rights allow ([#3181](https://github.com/Heey-Global/verity/issues/3181)) ([d0284c1](https://github.com/Heey-Global/verity/commit/d0284c128a6553029fd32cbb890e705facbd10bb))


### Bug Fixes

* **deps:** raise the minimatch override past the patched 11.0.8 ([#3164](https://github.com/Heey-Global/verity/issues/3164)) ([a515f97](https://github.com/Heey-Global/verity/commit/a515f970e5aac625772b283249192b6ad6005056))
* **deps:** update dependency @fastify/compress to v9.3.1 ([#3170](https://github.com/Heey-Global/verity/issues/3170)) ([230b323](https://github.com/Heey-Global/verity/commit/230b3232c16a51e3c664fb29c135f4cb4dee6859))
* **deps:** update dependency sharp to v0.35.6 ([#3171](https://github.com/Heey-Global/verity/issues/3171)) ([213f808](https://github.com/Heey-Global/verity/commit/213f8080b26e7f6b7638c6999500ea030a0364b8))
* **session:** keep the open pull request visible in chat ([#3160](https://github.com/Heey-Global/verity/issues/3160)) ([a0e3a54](https://github.com/Heey-Global/verity/commit/a0e3a545656b7c52f8a6bbc95823ce14f50ea3c6))

## [1.97.8](https://github.com/Heey-Global/verity/compare/mobile-v1.97.7...mobile-v1.97.8) (2026-12-01)


### Bug Fixes

* **mobile:** show network share access button labels ([#3155](https://github.com/Heey-Global/verity/issues/3155)) ([78dbc01](https://github.com/Heey-Global/verity/commit/78dbc01a5b2c1df503f540f257ff94c8e8aba001))

## [1.97.7](https://github.com/Heey-Global/verity/compare/mobile-v1.97.6...mobile-v1.97.7) (2026-12-01)


### Bug Fixes

* **deps:** Bump cross-spawn from 7.0.6 to 7.1.2 ([#3131](https://github.com/Heey-Global/verity/issues/3131)) ([be330ce](https://github.com/Heey-Global/verity/commit/be330ce7938e86a9af94ebfa8f6dbe9810eec506))
* **deps:** update dependency ws to v8.23.1 ([#3125](https://github.com/Heey-Global/verity/issues/3125)) ([fbba056](https://github.com/Heey-Global/verity/commit/fbba0565d212f492d00132c7bfd74e206498819d))
* **web:** show the app version and server release notes ([#3123](https://github.com/Heey-Global/verity/issues/3123)) ([85bcdeb](https://github.com/Heey-Global/verity/commit/85bcdebc8fa68da629d8310190f661bc423f73ef))


### Performance Improvements

* **mobile:** follow sessions without a project on their own topic ([#3148](https://github.com/Heey-Global/verity/issues/3148)) ([5ae636b](https://github.com/Heey-Global/verity/commit/5ae636b5f20e38c2de7dfcdd291c7e71a169b87f))

## [1.97.6](https://github.com/Heey-Global/verity/compare/mobile-v1.97.5...mobile-v1.97.6) (2026-11-30)


### Features

* **network-shares:** browse and change network share folders in the session file explorer ([#3118](https://github.com/Heey-Global/verity/issues/3118)) ([af27d69](https://github.com/Heey-Global/verity/commit/af27d694cc13fab81476059c8876dfb9b03c9fb1))


### Bug Fixes

* **deps:** update agent clis ([#3102](https://github.com/Heey-Global/verity/issues/3102)) ([782f628](https://github.com/Heey-Global/verity/commit/782f62818261e28406fd4f7bc4705c20b34d6ea4))


### Performance Improvements

* **server:** announce task writes from the store and observe a digest; trim Matrix bindings ([#3110](https://github.com/Heey-Global/verity/issues/3110)) ([4b4fcde](https://github.com/Heey-Global/verity/commit/4b4fcdefb30a11876f17fe20398e3ae11f12831a))

## [1.97.5](https://github.com/Heey-Global/verity/compare/mobile-v1.97.4...mobile-v1.97.5) (2026-11-29)


### Features

* **qa:** show what QA does in plain words, open its chat anytime, and keep QA beside the project on wide screens ([#3084](https://github.com/Heey-Global/verity/issues/3084)) ([59badf8](https://github.com/Heey-Global/verity/commit/59badf897afafa3b9ef971ec16c1b98c380ba487))


### Bug Fixes

* **storage:** let automatic reclamation free regenerable data under low disk ([#3095](https://github.com/Heey-Global/verity/issues/3095)) ([09b2165](https://github.com/Heey-Global/verity/commit/09b2165bec93eeac4f8d3f7ceff4c02e63827f28))


### Performance Improvements

* make session deletion fast and report admitted deletions as accepted ([#3099](https://github.com/Heey-Global/verity/issues/3099)) ([ebde5da](https://github.com/Heey-Global/verity/commit/ebde5da3842c644cc79a4f338219d2a1b83a8a42))

## [1.97.4](https://github.com/Heey-Global/verity/compare/mobile-v1.97.3...mobile-v1.97.4) (2026-11-29)


### Features

* **mobile:** show the project name in the session header ([#3075](https://github.com/Heey-Global/verity/issues/3075)) ([7159797](https://github.com/Heey-Global/verity/commit/7159797c23d35087ee48abb7d143f4f245b10e85))
* **mockups:** show HTML mockups whole and swipeable like pictures ([#3083](https://github.com/Heey-Global/verity/issues/3083)) ([55923ff](https://github.com/Heey-Global/verity/commit/55923ffd66ef8500e69d8ee7a26619332a14469a))
* **network-shares:** set network folder access per team member ([#3089](https://github.com/Heey-Global/verity/issues/3089)) ([8fd36cc](https://github.com/Heey-Global/verity/commit/8fd36cc24b83abab376cb1f21e0bc76900d0cbb7))


### Bug Fixes

* **dependencies:** support nested npm packages ([#3079](https://github.com/Heey-Global/verity/issues/3079)) ([3dd73d0](https://github.com/Heey-Global/verity/commit/3dd73d0ef81db2fa56e82c4869ee06ab0c4682d5))
* **deps:** update dependency @agentclientprotocol/sdk to v2.12.0 ([#3044](https://github.com/Heey-Global/verity/issues/3044)) ([840a48e](https://github.com/Heey-Global/verity/commit/840a48e19444f061609708f5c3587bbd2dcc648f))
* **deps:** update dependency @napi-rs/canvas to v1.2.1 ([#3065](https://github.com/Heey-Global/verity/issues/3065)) ([262ef8d](https://github.com/Heey-Global/verity/commit/262ef8d047495ca26f60c8ec44c49cd12e1fa6f0))
* **mobile:** align server resources with the Home bottom edge ([#3080](https://github.com/Heey-Global/verity/issues/3080)) ([a6723d8](https://github.com/Heey-Global/verity/commit/a6723d89c5417fa8307a748eb905d1f001708311))
* **mobile:** anchor Home server resources to the bottom ([#3077](https://github.com/Heey-Global/verity/issues/3077)) ([121f358](https://github.com/Heey-Global/verity/commit/121f358b663af3250b06c2d3b4ab72c98b8f6f09))
* **session:** filter completed PRs and align dismiss button ([#3082](https://github.com/Heey-Global/verity/issues/3082)) ([866798c](https://github.com/Heey-Global/verity/commit/866798c99f5ef90a5464213966b3039e36cad3e8))


### Performance Improvements

* **server:** revalidate Matrix bindings and announce public share changes ([#3076](https://github.com/Heey-Global/verity/issues/3076)) ([b95e8dc](https://github.com/Heey-Global/verity/commit/b95e8dcd4949d132f3349945ef716f8ede3cfdd1))
* **tasks:** compress and revalidate task list reads ([#3088](https://github.com/Heey-Global/verity/issues/3088)) ([49a944c](https://github.com/Heey-Global/verity/commit/49a944c6e062eb6bac01d3a949b19e0effb64e65))

## [1.97.3](https://github.com/Heey-Global/verity/compare/mobile-v1.97.2...mobile-v1.97.3) (2026-11-28)


### Features

* **mobile:** move the server widget to the end of Home and draw it as meters ([#3048](https://github.com/Heey-Global/verity/issues/3048)) ([294e125](https://github.com/Heey-Global/verity/commit/294e125faa6cfd49cce54c4bb6dae4473604078b))


### Bug Fixes

* **deps:** update agent clis ([#3043](https://github.com/Heey-Global/verity/issues/3043)) ([0afd851](https://github.com/Heey-Global/verity/commit/0afd8519510436806fb80c72635d3c45436dbe12))
* **live:** keep the last pull request status while a refresh is out ([#3049](https://github.com/Heey-Global/verity/issues/3049)) ([1ee8695](https://github.com/Heey-Global/verity/commit/1ee8695d0f5501ce89d320e835f2ed5ff67821d3))
* **mobile:** send MCP app tool calls as JSON so the server stops refusing them with 415 ([#3053](https://github.com/Heey-Global/verity/issues/3053)) ([2f96bf8](https://github.com/Heey-Global/verity/commit/2f96bf8636a7f0fa66f38e4ea10da2783eb49d02))

## [1.97.2](https://github.com/Heey-Global/verity/compare/mobile-v1.97.1...mobile-v1.97.2) (2026-11-27)


### Features

* **network-shares:** let agents create folders and rename, move and delete items ([#3032](https://github.com/Heey-Global/verity/issues/3032)) ([955aaaf](https://github.com/Heey-Global/verity/commit/955aaafae88e1e8d9872c8d30bcd2a4c9adccbfe))

## [1.97.1](https://github.com/Heey-Global/verity/compare/mobile-v1.97.0...mobile-v1.97.1) (2026-11-27)


### Features

* **live:** announce branch changes of open sessions in their session row ([#3022](https://github.com/Heey-Global/verity/issues/3022)) ([b265c2a](https://github.com/Heey-Global/verity/commit/b265c2a8baef386a85367ffeed46445c61200e40))
* **live:** announce changes that reach the overview only as invalidations ([#3028](https://github.com/Heey-Global/verity/issues/3028)) ([4f05bb9](https://github.com/Heey-Global/verity/commit/4f05bb97e1f19a41542b4fa34a413b421d00785f))
* **live:** announce server attention to administrators on a server topic ([#3016](https://github.com/Heey-Global/verity/issues/3016)) ([04f6e3c](https://github.com/Heey-Global/verity/commit/04f6e3c65ee7802af54a9bb4c80e094ab6e73c3b))
* **live:** stop watching overview routes that topics cover live ([#3031](https://github.com/Heey-Global/verity/issues/3031)) ([7118659](https://github.com/Heey-Global/verity/commit/71186595234a7a25aac43b0c45d98e3a5eb0d00f))
* **network-shares:** give agents SMB folders granted per project ([#3015](https://github.com/Heey-Global/verity/issues/3015)) ([9e36826](https://github.com/Heey-Global/verity/commit/9e368263b01bd8b2aa829b9dee915ba7eda169c4))


### Bug Fixes

* **network-shares:** treat a new account as a new target and harden the follow-ups ([#3027](https://github.com/Heey-Global/verity/issues/3027)) ([d917906](https://github.com/Heey-Global/verity/commit/d917906a82c34bd1b069baa10c2c470b45a49cd5))
* **release:** close undeliverable OTA release PRs and surface OTA update status ([#3025](https://github.com/Heey-Global/verity/issues/3025)) ([f336eee](https://github.com/Heey-Global/verity/commit/f336eee52b0dd90384ad20aaf74aa01d21c944d8))

## [1.96.3](https://github.com/Heey-Global/verity/compare/mobile-v1.96.2...mobile-v1.96.3) (2026-11-27)


### Features

* **live:** publish the full sandbox update state as sandbox.update ([#2989](https://github.com/Heey-Global/verity/issues/2989)) ([3e8fd6a](https://github.com/Heey-Global/verity/commit/3e8fd6a2c82afb3f4de1d839edbc01b72e8a0a52))


### Bug Fixes

* **deps:** update agent clis ([#2836](https://github.com/Heey-Global/verity/issues/2836)) ([bdfd3f3](https://github.com/Heey-Global/verity/commit/bdfd3f3555474653f96c7e3aae26e82722c2bfb8))
* **deps:** update dependency @agentclientprotocol/sdk to v2.9.1 ([#2892](https://github.com/Heey-Global/verity/issues/2892)) ([0817320](https://github.com/Heey-Global/verity/commit/0817320e646b69ba2d3e83b5e5da7dda69092220))
* **mobile:** hide administrator actions in member settings ([#2991](https://github.com/Heey-Global/verity/issues/2991)) ([e7e1e80](https://github.com/Heey-Global/verity/commit/e7e1e80309860e19e28d1eaacd134c58f65cd3ad))

## [1.96.2](https://github.com/Heey-Global/verity/compare/mobile-v1.96.1...mobile-v1.96.2) (2026-11-27)


### Features

* **assistant:** decide Verity's handoffs on their card in the panel ([#2976](https://github.com/Heey-Global/verity/issues/2976)) ([b80cef1](https://github.com/Heey-Global/verity/commit/b80cef198a7ffbe3d5511a1f4fbf258d9f217afb))
* **live:** publish release and toolkit drift changes as project events ([#2985](https://github.com/Heey-Global/verity/issues/2985)) ([591b8da](https://github.com/Heey-Global/verity/commit/591b8da67707177a5c8843598bbdbd32c177ffc5))
* **live:** read a pull request fresh when its session is opened ([#2978](https://github.com/Heey-Global/verity/issues/2978)) ([373f2b3](https://github.com/Heey-Global/verity/commit/373f2b323bac523e9cecffe1ce56cc8372750587))

## [1.96.1](https://github.com/Heey-Global/verity/compare/mobile-v1.96.0...mobile-v1.96.1) (2026-11-26)


### Features

* **live:** publish session status as session.summary events ([#2972](https://github.com/Heey-Global/verity/issues/2972)) ([5d958b7](https://github.com/Heey-Global/verity/commit/5d958b7a6a3f0b0c8b880d346d93145fc2677efd))

## [1.95.8](https://github.com/Heey-Global/verity/compare/mobile-v1.95.7...mobile-v1.95.8) (2026-11-26)


### Features

* **live:** list Home's projects from the shared overview store ([#2952](https://github.com/Heey-Global/verity/issues/2952)) ([af0af37](https://github.com/Heey-Global/verity/commit/af0af37dbe3e639ac81283ba6333256313e3ec38))
* **live:** show the project page from one shared overview store ([#2947](https://github.com/Heey-Global/verity/issues/2947)) ([1fa343d](https://github.com/Heey-Global/verity/commit/1fa343dc604b35a014f41b120c521a4ee8af19eb))
* **mobile:** keep session requests in the transcript ([#2945](https://github.com/Heey-Global/verity/issues/2945)) ([65b6d0a](https://github.com/Heey-Global/verity/commit/65b6d0a8e6b507f69a2a52c070b4f9b1ba59e7ed))


### Bug Fixes

* **performance:** reduce polling and unblock branch reads ([#2951](https://github.com/Heey-Global/verity/issues/2951)) ([7288001](https://github.com/Heey-Global/verity/commit/728800100176025e08a250c4a8da80e9acfccbb4))

## [1.95.7](https://github.com/Heey-Global/verity/compare/mobile-v1.95.6...mobile-v1.95.7) (2026-11-26)


### Features

* **live:** publish pull request status as domain events ([#2936](https://github.com/Heey-Global/verity/issues/2936)) ([de60722](https://github.com/Heey-Global/verity/commit/de60722b8da8c62d4678668d46d797b0e61b1877))
* **live:** share one overview store and topic subscription across views ([#2944](https://github.com/Heey-Global/verity/issues/2944)) ([06dbb09](https://github.com/Heey-Global/verity/commit/06dbb094e2239844c736d789771180aa5795915f))


### Bug Fixes

* **mobile:** keep approval buttons reachable above long requests ([#2943](https://github.com/Heey-Global/verity/issues/2943)) ([2561cc0](https://github.com/Heey-Global/verity/commit/2561cc07d251793d96a8d6129bbe8728e0833aec))
* **mobile:** show active sessions ahead of mockup reviews ([#2941](https://github.com/Heey-Global/verity/issues/2941)) ([6ede2f7](https://github.com/Heey-Global/verity/commit/6ede2f731df9a820c6bde34af8f142c5d505474a))
* **tasks:** leave dropped and older done tasks out of the default list ([#2935](https://github.com/Heey-Global/verity/issues/2935)) ([099f663](https://github.com/Heey-Global/verity/commit/099f66331ca7a8e4570f823822c8dba8129b9f96))

## [1.95.6](https://github.com/Heey-Global/verity/compare/mobile-v1.95.5...mobile-v1.95.6) (2026-11-26)


### Features

* **live:** domain-event topics on the live connection (protocol 2) ([#2915](https://github.com/Heey-Global/verity/issues/2915)) ([c72309b](https://github.com/Heey-Global/verity/commit/c72309bfbb84e407d3e88cc51d12ce1a1c36a59a))
* **live:** publish answered requests and Quick Actions as domain events ([#2923](https://github.com/Heey-Global/verity/issues/2923)) ([e113832](https://github.com/Heey-Global/verity/commit/e113832566aaddbb110917efad5ef4c8be9d3616))
* **live:** publish sandbox lifecycle, update and project changes as domain events ([#2930](https://github.com/Heey-Global/verity/issues/2930)) ([c5c3e10](https://github.com/Heey-Global/verity/commit/c5c3e10f68b3e20d8b112972ea4295001c94cfd0))


### Bug Fixes

* **mobile:** stop hidden session screens from polling secret approvals ([#2925](https://github.com/Heey-Global/verity/issues/2925)) ([413427a](https://github.com/Heey-Global/verity/commit/413427a8c0cdd5ef945b2ce5f00c6746d2eaf2a3))
* **tasks:** load only the tasks a view shows, and only while it is open ([#2928](https://github.com/Heey-Global/verity/issues/2928)) ([b44359b](https://github.com/Heey-Global/verity/commit/b44359b9977a2d26dcd778520294816634bd1e26))

## [1.95.5](https://github.com/Heey-Global/verity/compare/mobile-v1.95.4...mobile-v1.95.5) (2026-11-25)


### Features

* **server:** count outbound calls per target and cause ([#2910](https://github.com/Heey-Global/verity/issues/2910)) ([7d8c7ca](https://github.com/Heey-Global/verity/commit/7d8c7ca1df5531fb6dcf609b4d5e299e7e5b7837))
* **server:** in-memory server monitoring and diagnostic report ([#2905](https://github.com/Heey-Global/verity/issues/2905)) ([f2febee](https://github.com/Heey-Global/verity/commit/f2febee15153fd1c1561e87971252460acfd3164))


### Bug Fixes

* **mobile:** keep project requests from covering the session chat ([#2912](https://github.com/Heey-Global/verity/issues/2912)) ([35d98ca](https://github.com/Heey-Global/verity/commit/35d98caca724d0d4746c5996b470c212ed5bf2c1))


### Performance Improvements

* **live:** compress and revalidate overview reads, settle Home cards ([#2909](https://github.com/Heey-Global/verity/issues/2909)) ([a8dd0ff](https://github.com/Heey-Global/verity/commit/a8dd0ffec4d3fa8b9cb5f799457780ff2ba954a5))

## [1.95.4](https://github.com/Heey-Global/verity/compare/mobile-v1.95.3...mobile-v1.95.4) (2026-11-25)


### Features

* **doppler:** support multiple connections and project bindings ([#2885](https://github.com/Heey-Global/verity/issues/2885)) ([cf7bf80](https://github.com/Heey-Global/verity/commit/cf7bf805b056761854ec0ec148b61e747ff39b4d))
* **mockups:** support interactive HTML reviews ([#2865](https://github.com/Heey-Global/verity/issues/2865)) ([127c0be](https://github.com/Heey-Global/verity/commit/127c0be76807ca510ce1b55142344a6ae979ae23))


### Bug Fixes

* **deps:** update dependency @devcontainers/cli to v0.91.0 ([#2873](https://github.com/Heey-Global/verity/issues/2873)) ([17a7bfc](https://github.com/Heey-Global/verity/commit/17a7bfc8537249d566d503198df9d4cf5db545f2))
* **deps:** update dependency @fastify/rate-limit to v11.3.0 ([#2874](https://github.com/Heey-Global/verity/issues/2874)) ([7b818db](https://github.com/Heey-Global/verity/commit/7b818dbde9fa95a36961af6ba5da335e0e8c529f))
* **deps:** update dependency @napi-rs/canvas to v1.2.0 ([#2875](https://github.com/Heey-Global/verity/issues/2875)) ([68690fa](https://github.com/Heey-Global/verity/commit/68690fac44030f7af6df259e87c2234c33ca1d01))

## [1.95.3](https://github.com/Heey-Global/verity/compare/mobile-v1.95.2...mobile-v1.95.3) (2026-11-23)


### Features

* **mobile:** select multiple recent images in the add menu ([#2858](https://github.com/Heey-Global/verity/issues/2858)) ([373122b](https://github.com/Heey-Global/verity/commit/373122b10d38f1565d5fae671abf2c850e6a84a4))


### Bug Fixes

* **mobile:** keep project rename input visible ([#2854](https://github.com/Heey-Global/verity/issues/2854)) ([9e384ff](https://github.com/Heey-Global/verity/commit/9e384ff5089a2b4fb990c938019e7b604b9f1545))
* **mobile:** reduce secret approval card text size ([#2855](https://github.com/Heey-Global/verity/issues/2855)) ([5e1d795](https://github.com/Heey-Global/verity/commit/5e1d795e070b1bf36026aee79f9aaa938ffbdbe8))
* **session:** show pull requests across repositories ([#2847](https://github.com/Heey-Global/verity/issues/2847)) ([36c03bc](https://github.com/Heey-Global/verity/commit/36c03bcea2d032d7d0af781ac8b60c980e52c9ec))

## [1.95.2](https://github.com/Heey-Global/verity/compare/mobile-v1.95.1...mobile-v1.95.2) (2026-11-23)


### Features

* **team:** address session requests to the person who asked ([#2840](https://github.com/Heey-Global/verity/issues/2840)) ([56ea677](https://github.com/Heey-Global/verity/commit/56ea677902c258a441d6cc44013cce234cf95db2))


### Bug Fixes

* **secrets:** shorten approval cards and hide legacy chat notices ([#2842](https://github.com/Heey-Global/verity/issues/2842)) ([681fb88](https://github.com/Heey-Global/verity/commit/681fb88a4eb072fae1250e7627ecc22d1f6506af))

## [1.95.1](https://github.com/Heey-Global/verity/compare/mobile-v1.95.0...mobile-v1.95.1) (2026-11-22)


### Bug Fixes

* **secrets:** streamline approval cards and continuation in chat ([#2825](https://github.com/Heey-Global/verity/issues/2825)) ([2a280d2](https://github.com/Heey-Global/verity/commit/2a280d2dbe595cb30c73316328bba91817aeb2f7))

## [1.94.8](https://github.com/Heey-Global/verity/compare/mobile-v1.94.7...mobile-v1.94.8) (2026-11-22)


### Features

* **mobile:** show session collaboration in the session header ([#2805](https://github.com/Heey-Global/verity/issues/2805)) ([dac29b5](https://github.com/Heey-Global/verity/commit/dac29b52eaa6d5ff1ad88892d3fa89801b51a74b))


### Bug Fixes

* **home:** rank recent sessions by message activity ([#2808](https://github.com/Heey-Global/verity/issues/2808)) ([e70f36f](https://github.com/Heey-Global/verity/commit/e70f36faf7c96689817ee675aee6359902ebcd48))

## [1.94.7](https://github.com/Heey-Global/verity/compare/mobile-v1.94.6...mobile-v1.94.7) (2026-11-22)


### Features

* **mobile:** explain the AI account as the next step after joining ([#2771](https://github.com/Heey-Global/verity/issues/2771)) ([c2f07c0](https://github.com/Heey-Global/verity/commit/c2f07c0f99c3c28eb016c2d22c5f6dff48172343))
* **mobile:** show the project's state on its page as on its card ([#2774](https://github.com/Heey-Global/verity/issues/2774)) ([f2c6bf1](https://github.com/Heey-Global/verity/commit/f2c6bf13e32585d341bc396fdbf69ac6e66a709c))


### Bug Fixes

* **deps:** update agent clis ([#2783](https://github.com/Heey-Global/verity/issues/2783)) ([0cbde2b](https://github.com/Heey-Global/verity/commit/0cbde2ba4ad3506cffa2e50a4e5f6ea7b7de0476))
* **deps:** update dependency @agentclientprotocol/sdk to v2.8.0 ([#2787](https://github.com/Heey-Global/verity/issues/2787)) ([0682b91](https://github.com/Heey-Global/verity/commit/0682b917110fd4aaa2dd10fe07c21ac7cd9ce81c))
* **mobile:** align server update check with app card ([#2768](https://github.com/Heey-Global/verity/issues/2768)) ([21ae0e6](https://github.com/Heey-Global/verity/commit/21ae0e6d122c1b458f14bd38803a1742e4fb476b))
* **mobile:** keep permission overviews readable and complete ([#2778](https://github.com/Heey-Global/verity/issues/2778)) ([6a8c2bc](https://github.com/Heey-Global/verity/commit/6a8c2bc655afd03e10789cbec03a2682d98115dd))
* **mobile:** prioritize model picker catalog requests ([#2775](https://github.com/Heey-Global/verity/issues/2775)) ([1317119](https://github.com/Heey-Global/verity/commit/13171199a3f80a267006760d3710a87dfc8e6945))
* **server:** read Claude's sign-in URL once from its terminal hyperlink ([#2770](https://github.com/Heey-Global/verity/issues/2770)) ([9c222bd](https://github.com/Heey-Global/verity/commit/9c222bdeae5a3732ff7a63363e8e64bf5b4401fe))

## [1.94.6](https://github.com/Heey-Global/verity/compare/mobile-v1.94.5...mobile-v1.94.6) (2026-11-21)


### ⚠ BREAKING CHANGES

* **projects:** require consent before delivering project inquiries ([#2760](https://github.com/Heey-Global/verity/issues/2760))

### Features

* **assistant:** explain how to grant the assistant a project ([#2756](https://github.com/Heey-Global/verity/issues/2756)) ([767ba5a](https://github.com/Heey-Global/verity/commit/767ba5ab0e229c9ca23f6826c716ca26d461017a))
* **assistant:** read back the outcome of the assistant's own handoffs ([#2759](https://github.com/Heey-Global/verity/issues/2759)) ([4c6f844](https://github.com/Heey-Global/verity/commit/4c6f844fb9367cfe85817b8e9fe574b5a360be7e))
* **assistant:** report delegated session results back to the assistant ([#2758](https://github.com/Heey-Global/verity/issues/2758)) ([33ac61b](https://github.com/Heey-Global/verity/commit/33ac61b08d7527e9b33bd9ec4b92092b1592f753))
* **knowledge:** manage Shared and project knowledge in one file explorer ([#2740](https://github.com/Heey-Global/verity/issues/2740)) ([f68bbb6](https://github.com/Heey-Global/verity/commit/f68bbb6c4f6de5166bff135134e93e537fe40736))
* **projects:** require consent before delivering project inquiries ([#2760](https://github.com/Heey-Global/verity/issues/2760)) ([d3621b6](https://github.com/Heey-Global/verity/commit/d3621b676dad56264b00f95a5da88979f37d724a))
* **qa:** give every coding project its own QA role ([#2762](https://github.com/Heey-Global/verity/issues/2762)) ([442934b](https://github.com/Heey-Global/verity/commit/442934b47b7fc795627ec4932b4e81d5ebac76a7))
* **sessions:** coordinate linked sessions from chat ([#2739](https://github.com/Heey-Global/verity/issues/2739)) ([cc20fec](https://github.com/Heey-Global/verity/commit/cc20feceaa021250765d4fb3adc227cfc5817df7))


### Bug Fixes

* **approvals:** persist pending firewall and secret requests ([#2738](https://github.com/Heey-Global/verity/issues/2738)) ([5668d42](https://github.com/Heey-Global/verity/commit/5668d42743f277465dff58dcd451cd9a4dd0e463))
* **deps:** restore compatible patched plist parser ([#2761](https://github.com/Heey-Global/verity/issues/2761)) ([bcdeb7c](https://github.com/Heey-Global/verity/commit/bcdeb7cf5118f8775830f96ebe8eed1afd205c0c))
* **deps:** update agent clis ([#2752](https://github.com/Heey-Global/verity/issues/2752)) ([a503c63](https://github.com/Heey-Global/verity/commit/a503c633b1e806ecccf2e5ed96b658dbe10cba73))
* **deps:** update dependency minimatch to v11.0.9 ([#2749](https://github.com/Heey-Global/verity/issues/2749)) ([388f724](https://github.com/Heey-Global/verity/commit/388f724aa48d73ce63d4fb6a85819769ca28b441))
* **mcp-apps:** serve isolated documents outside the parent CSP ([#2744](https://github.com/Heey-Global/verity/issues/2744)) ([a46a824](https://github.com/Heey-Global/verity/commit/a46a8245bd094999408edd50269c3d6fbf7cbbe5))
* **mobile:** lead every Needs you entry with the session tile ([#2754](https://github.com/Heey-Global/verity/issues/2754)) ([399c635](https://github.com/Heey-Global/verity/commit/399c635b37eee775c9e0065dd4e5ba66d01791c1))
* **sessions:** use visible names in handoff choices and approvals ([#2755](https://github.com/Heey-Global/verity/issues/2755)) ([e23eb56](https://github.com/Heey-Global/verity/commit/e23eb56f67a636624c2680d948e4c89bfab3f570))

## [1.94.5](https://github.com/Heey-Global/verity/compare/mobile-v1.94.4...mobile-v1.94.5) (2026-11-20)


### Features

* **home:** keep recent sessions reachable below results ([#2721](https://github.com/Heey-Global/verity/issues/2721)) ([7592a38](https://github.com/Heey-Global/verity/commit/7592a381abb27a85702eb55a71608e1778937745))
* **mobile:** make the floating V the only way to Verity and open Shared knowledge from Home ([#2725](https://github.com/Heey-Global/verity/issues/2725)) ([67808b3](https://github.com/Heey-Global/verity/commit/67808b3184ce31e03436c53b336d1b6c005f82c9))
* **mobile:** open linked sessions from header chips ([#2722](https://github.com/Heey-Global/verity/issues/2722)) ([b23965c](https://github.com/Heey-Global/verity/commit/b23965ca0a0b9b890506104127930e67c4f707e9))


### Bug Fixes

* **mobile:** bound permission content in work list cards ([#2719](https://github.com/Heey-Global/verity/issues/2719)) ([47c59c6](https://github.com/Heey-Global/verity/commit/47c59c61f3c00cfb09c655ab3d1dbef1f3823f2c))
* **mobile:** collapse the pinned plan after sending decision answers ([#2729](https://github.com/Heey-Global/verity/issues/2729)) ([7cf712c](https://github.com/Heey-Global/verity/commit/7cf712cc677d3fbeefca1df5c85c0da399a8015b))
* **mobile:** keep every pending permission answerable in the session ([#2731](https://github.com/Heey-Global/verity/issues/2731)) ([8f0e8e1](https://github.com/Heey-Global/verity/commit/8f0e8e168c3358e9d96b4b3c9318255984572150))

## [1.94.4](https://github.com/Heey-Global/verity/compare/mobile-v1.94.3...mobile-v1.94.4) (2026-11-19)


### Bug Fixes

* **mcp:** reach tailnet and private MCP servers and explain setup failures ([#2704](https://github.com/Heey-Global/verity/issues/2704)) ([0ca6992](https://github.com/Heey-Global/verity/commit/0ca6992601f127da47e403568af432801d8a807d))
* **server:** return published session progress to Verity Control ([#2709](https://github.com/Heey-Global/verity/issues/2709)) ([9d3bcc1](https://github.com/Heey-Global/verity/commit/9d3bcc12d8a7978a4deb2a9811d3084258e16290))

## [1.94.3](https://github.com/Heey-Global/verity/compare/mobile-v1.94.2...mobile-v1.94.3) (2026-11-19)


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v2.7.0 ([#2692](https://github.com/Heey-Global/verity/issues/2692)) ([5acf3b5](https://github.com/Heey-Global/verity/commit/5acf3b5b8946d3bd36b685936d00ac422b26ffdf))

## [1.94.2](https://github.com/Heey-Global/verity/compare/mobile-v1.94.1...mobile-v1.94.2) (2026-11-18)


### Features

* **dependencies:** share unchanged dependency files across sessions ([#2683](https://github.com/Heey-Global/verity/issues/2683)) ([0f77af5](https://github.com/Heey-Global/verity/commit/0f77af568277f8155c8d2cf534f7f40d0a7a802d))
* **mobile:** scan a team invitation QR code when joining a project ([#2688](https://github.com/Heey-Global/verity/issues/2688)) ([47b1b98](https://github.com/Heey-Global/verity/commit/47b1b98a8843df306cab32a8af94fc862d754cab))


### Bug Fixes

* **mobile:** keep command approvals compact in overview ([#2672](https://github.com/Heey-Global/verity/issues/2672)) ([b838899](https://github.com/Heey-Global/verity/commit/b838899ddf6caa5bc0f7f2612be9f03ed1e5ab96))
* **mobile:** light the whole row while a row with an action or answers is pressed ([#2685](https://github.com/Heey-Global/verity/issues/2685)) ([1ce3ce8](https://github.com/Heey-Global/verity/commit/1ce3ce8d7a198429239047462ee03915cb5c121a))
* **mobile:** stop team joins failing on React Native's AbortSignal ([#2687](https://github.com/Heey-Global/verity/issues/2687)) ([836e47e](https://github.com/Heey-Global/verity/commit/836e47edaf241a4ce8ac06d6a6097bba09ff2878))
* **team:** report missing team sharing instead of waiting for a link forever ([#2686](https://github.com/Heey-Global/verity/issues/2686)) ([336a83d](https://github.com/Heey-Global/verity/commit/336a83d07e66654e4b866649bda2231289be32e8))

## [1.94.1](https://github.com/Heey-Global/verity/compare/mobile-v1.94.0...mobile-v1.94.1) (2026-11-17)


### Bug Fixes

* **deps:** update agent clis ([#2650](https://github.com/Heey-Global/verity/issues/2650)) ([85659c1](https://github.com/Heey-Global/verity/commit/85659c1c6c968745cd1456f437005a43dcdee701))
* **deps:** update dependency fast-xml-parser to v5.12.1 ([#2648](https://github.com/Heey-Global/verity/issues/2648)) ([962ebf5](https://github.com/Heey-Global/verity/commit/962ebf52295d7819418e1b9df67400797c280050))
* **mobile:** match session listing approvals in overview ([#2658](https://github.com/Heey-Global/verity/issues/2658)) ([2e008c9](https://github.com/Heey-Global/verity/commit/2e008c93289fcf448673bf354fa2eb4727993e24))
* **settings:** consolidate AI accounts without reconnecting ([#2637](https://github.com/Heey-Global/verity/issues/2637)) ([0a6bc82](https://github.com/Heey-Global/verity/commit/0a6bc8267d8ab7bcd8de8a7c3ac0dee12f76be56))

## [1.92.1](https://github.com/Heey-Global/verity/compare/mobile-v1.92.0...mobile-v1.92.1) (2026-11-14)


### Features

* **mobile:** show server updates and outages once, in a central connection bar ([#2562](https://github.com/Heey-Global/verity/issues/2562)) ([7c1dc2b](https://github.com/Heey-Global/verity/commit/7c1dc2bf60b0d7bba178a50a023481182c017473))


### Bug Fixes

* **deps:** update agent clis ([#2566](https://github.com/Heey-Global/verity/issues/2566)) ([eff01ad](https://github.com/Heey-Global/verity/commit/eff01ad4802b2c875c4a71bd889528bba939b7cd))
* **deps:** update dependency @agentclientprotocol/sdk to v2.6.0 ([#2567](https://github.com/Heey-Global/verity/issues/2567)) ([62fc99b](https://github.com/Heey-Global/verity/commit/62fc99b88ba3c4f31b7c292119b73cd390780d97))
* **deps:** update dependency minimatch to v11.0.7 ([#2564](https://github.com/Heey-Global/verity/issues/2564)) ([d69ce10](https://github.com/Heey-Global/verity/commit/d69ce10cadd200a05d387b17e4f11e7b0d90f6d3))
* **events:** render choices when several options are recommended ([#2570](https://github.com/Heey-Global/verity/issues/2570)) ([649d61f](https://github.com/Heey-Global/verity/commit/649d61fafaddf3689ae7648ca221511159ad3c43))
* **sandbox:** prepare dependencies in repositories opened into a session ([#2572](https://github.com/Heey-Global/verity/issues/2572)) ([e0cb8a3](https://github.com/Heey-Global/verity/commit/e0cb8a31fcd2639e416a8c0e7aa7e12dbcb4dc68))
* **session:** keep Claude turns open while background work runs ([#2571](https://github.com/Heey-Global/verity/issues/2571)) ([4eb7026](https://github.com/Heey-Global/verity/commit/4eb7026ea62e14fa376d258fc4eee94a45df24e3))

## [1.91.1](https://github.com/Heey-Global/verity/compare/mobile-v1.91.0...mobile-v1.91.1) (2026-11-12)


### Bug Fixes

* **mobile:** keep project reorder attached across tab switches ([#2540](https://github.com/Heey-Global/verity/issues/2540)) ([7f11985](https://github.com/Heey-Global/verity/commit/7f119853e500302bb2b3bed8c6a640426d0b61b6))

## [1.90.1](https://github.com/Heey-Global/verity/compare/mobile-v1.90.0...mobile-v1.90.1) (2026-11-12)


### Features

* **mobile:** unify project card states and agent marks ([#2534](https://github.com/Heey-Global/verity/issues/2534)) ([1e9ee51](https://github.com/Heey-Global/verity/commit/1e9ee51c65d48ea344b5d351bd98e112e77cfebf))


### Bug Fixes

* **deps:** update dependency ws to v8.22.2 ([#2530](https://github.com/Heey-Global/verity/issues/2530)) ([15ea612](https://github.com/Heey-Global/verity/commit/15ea612851349bf21dfc67e9d88298d8b651e6ee))
* **mobile:** reorder project cards with a long press ([#2531](https://github.com/Heey-Global/verity/issues/2531)) ([f9977c9](https://github.com/Heey-Global/verity/commit/f9977c903fdab07f975d0082fd6395ff93d18a7a))

## [1.89.6](https://github.com/Heey-Global/verity/compare/mobile-v1.89.5...mobile-v1.89.6) (2026-11-11)


### Features

* **claude:** replace Fable 5.1 with Fable 5.2 ([#2514](https://github.com/Heey-Global/verity/issues/2514)) ([3a38c5c](https://github.com/Heey-Global/verity/commit/3a38c5c0b6b9287221095c50d2bf2de916c4a0eb))


### Bug Fixes

* **mobile:** restore explicit project sorting mode ([#2518](https://github.com/Heey-Global/verity/issues/2518)) ([150f154](https://github.com/Heey-Global/verity/commit/150f15470a831c70a7883079846c61b9bda3a134))

## [1.89.5](https://github.com/Heey-Global/verity/compare/mobile-v1.89.4...mobile-v1.89.5) (2026-11-11)


### Bug Fixes

* **server:** report sandbox update attempts truthfully and back off failed recreates ([#2498](https://github.com/Heey-Global/verity/issues/2498)) ([c4c2f9c](https://github.com/Heey-Global/verity/commit/c4c2f9cd95cf45a5a903661ae576eb6fb0b9e4b0))

## [1.89.4](https://github.com/Heey-Global/verity/compare/mobile-v1.89.3...mobile-v1.89.4) (2026-11-10)


### Bug Fixes

* **deps:** update agent clis ([#2490](https://github.com/Heey-Global/verity/issues/2490)) ([ba95874](https://github.com/Heey-Global/verity/commit/ba9587466ea1f2a343ce919da1897e180f553000))
* **deps:** update dependency @agentclientprotocol/sdk to v2.5.0 ([#2491](https://github.com/Heey-Global/verity/issues/2491)) ([d20ee43](https://github.com/Heey-Global/verity/commit/d20ee43e7da2d346aaa78753d8e44539ac27d92a))

## [1.89.3](https://github.com/Heey-Global/verity/compare/mobile-v1.89.2...mobile-v1.89.3) (2026-11-10)


### Bug Fixes

* **agents:** explain multi-repository session workflows ([#2481](https://github.com/Heey-Global/verity/issues/2481)) ([67a66e2](https://github.com/Heey-Global/verity/commit/67a66e2970831114dfe642fe95666a065e5a6db0))
* **mobile:** keep session categories stable across Home and projects ([#2487](https://github.com/Heey-Global/verity/issues/2487)) ([792fbe3](https://github.com/Heey-Global/verity/commit/792fbe3ca0d6c9325e575d2d3c591f3b79992733))
* **mobile:** prioritize working status over unread indicators ([#2486](https://github.com/Heey-Global/verity/issues/2486)) ([e112f8b](https://github.com/Heey-Global/verity/commit/e112f8b63b40da69140877a0d4a26c3f050b99a9))

## [1.89.2](https://github.com/Heey-Global/verity/compare/mobile-v1.89.1...mobile-v1.89.2) (2026-11-09)


### Bug Fixes

* **mobile:** retain selected recording across reconnects ([#2474](https://github.com/Heey-Global/verity/issues/2474)) ([6962259](https://github.com/Heey-Global/verity/commit/6962259e7932c616dc98baf19d373d84a066e772))

## [1.89.1](https://github.com/Heey-Global/verity/compare/mobile-v1.89.0...mobile-v1.89.1) (2026-11-09)


### Features

* **projects:** add independent names and inline profile editing ([#2462](https://github.com/Heey-Global/verity/issues/2462)) ([7b495e9](https://github.com/Heey-Global/verity/commit/7b495e944a8dbaf6c46b6db89a3623debc7e7b73))

## [1.88.1](https://github.com/Heey-Global/verity/compare/mobile-v1.88.0...mobile-v1.88.1) (2026-11-08)


### Features

* **knowledge:** rename Sources entries and share swipe actions across lists ([#2434](https://github.com/Heey-Global/verity/issues/2434)) ([9ae4c6b](https://github.com/Heey-Global/verity/commit/9ae4c6b21f0e382a06a142485134532c0420dc88))
* **mobile:** show working, new and waiting signals on project cards ([#2435](https://github.com/Heey-Global/verity/issues/2435)) ([e61ac5e](https://github.com/Heey-Global/verity/commit/e61ac5ec9b98d47793be22718cc7ea1c85942243))


### Bug Fixes

* **mobile:** match project cards to session list width ([#2438](https://github.com/Heey-Global/verity/issues/2438)) ([cb7103f](https://github.com/Heey-Global/verity/commit/cb7103fdb1c074dd8e2b7a8411c8400c1e7b78ff))
* **mobile:** unify live session groups across Home and projects ([#2439](https://github.com/Heey-Global/verity/issues/2439)) ([cd9747b](https://github.com/Heey-Global/verity/commit/cd9747bb1c821b7b7e5d04984bbd24acf8357dfb))
* **server:** wait for sandbox agent connections before starting a turn ([#2432](https://github.com/Heey-Global/verity/issues/2432)) ([e4f2cfe](https://github.com/Heey-Global/verity/commit/e4f2cfeeb7c5b8715b084605128d0231aeaa280d))

## [1.87.1](https://github.com/Heey-Global/verity/compare/mobile-v1.87.0...mobile-v1.87.1) (2026-11-08)


### Features

* **wiki:** run Wiki maintenance when something new happened ([#2423](https://github.com/Heey-Global/verity/issues/2423)) ([9e49efa](https://github.com/Heey-Global/verity/commit/9e49efab816364fe05bd52723d3063fa1826c703))


### Bug Fixes

* **mobile:** highlight the complete selected session row ([#2427](https://github.com/Heey-Global/verity/issues/2427)) ([479361b](https://github.com/Heey-Global/verity/commit/479361bda6e8986eb50ab590cc2885c654b6f5b3))
* **mobile:** return reselected tabs to their root ([#2429](https://github.com/Heey-Global/verity/issues/2429)) ([8af19f1](https://github.com/Heey-Global/verity/commit/8af19f194f17a68807cf6ce83e049ea0d526a136))
* **wiki:** restrict maintenance to Verity tools across backends ([#2428](https://github.com/Heey-Global/verity/issues/2428)) ([00fcae0](https://github.com/Heey-Global/verity/commit/00fcae027545df6263e41a3453e25b700e687358))

## [1.86.3](https://github.com/Heey-Global/verity/compare/mobile-v1.86.2...mobile-v1.86.3) (2026-11-08)


### Features

* **files:** unify swipe actions and simplify knowledge navigation ([#2393](https://github.com/Heey-Global/verity/issues/2393)) ([7dd390d](https://github.com/Heey-Global/verity/commit/7dd390d537a9fa404e15d68b2d70d8065e888a14))
* **mockups:** enlarge a screen from the review to full size ([#2402](https://github.com/Heey-Global/verity/issues/2402)) ([29f6cc3](https://github.com/Heey-Global/verity/commit/29f6cc37b1bde9d74afc1f4449e92bb490311826))


### Bug Fixes

* **deps:** update dependency @fastify/websocket to v11.3.7 ([#2397](https://github.com/Heey-Global/verity/issues/2397)) ([d8c8b56](https://github.com/Heey-Global/verity/commit/d8c8b56c856c5272e8c233244307ba47db602794))
* **deps:** update dependency graphql to v17.1.0 ([#2399](https://github.com/Heey-Global/verity/issues/2399)) ([c78e43b](https://github.com/Heey-Global/verity/commit/c78e43b1b51a9281e2d408dff5a7e191109cc08e))
* **deps:** update dependency sigstore to v5.0.1 ([#2398](https://github.com/Heey-Global/verity/issues/2398)) ([23c34c9](https://github.com/Heey-Global/verity/commit/23c34c917bb8652762cb40e7d7d34fd42a88112f))
* **meetings:** allow early calendar joins and keep link entry above keyboard ([#2389](https://github.com/Heey-Global/verity/issues/2389)) ([1b031f2](https://github.com/Heey-Global/verity/commit/1b031f27a908680fdb351a67c4a6bd0124df0e7f))
* **mobile:** show mockup reviews as blue action indicators ([#2403](https://github.com/Heey-Global/verity/issues/2403)) ([a7ff808](https://github.com/Heey-Global/verity/commit/a7ff808ff49ea9b0006a8225eb057973709fdcf4))
* **mobile:** unify Home replies and recover stale mockup reviews ([#2386](https://github.com/Heey-Global/verity/issues/2386)) ([7f5e330](https://github.com/Heey-Global/verity/commit/7f5e3309ccddcb15ba128ca8a6e273492118e7e1))
* **mobile:** unify vulnerabilities navigation and prevent header truncation ([#2400](https://github.com/Heey-Global/verity/issues/2400)) ([9428de9](https://github.com/Heey-Global/verity/commit/9428de9ec4c29c6880e0bf873ea6a9dde4e504bf))

## [1.86.2](https://github.com/Heey-Global/verity/compare/mobile-v1.86.1...mobile-v1.86.2) (2026-11-07)


### Features

* **instructions:** show repository AGENTS.md beside project Instructions ([#2381](https://github.com/Heey-Global/verity/issues/2381)) ([17f7cd6](https://github.com/Heey-Global/verity/commit/17f7cd646124c208d1579f5d6c9ff58324fcc289))
* **mobile:** open the project Wiki on a start page with readable, linked pages ([#2380](https://github.com/Heey-Global/verity/issues/2380)) ([a616825](https://github.com/Heey-Global/verity/commit/a616825d76b8bdc2429ec400da1510bcfc532bd9))
* **mobile:** sink merged sessions and append status changes to their tier ([#2378](https://github.com/Heey-Global/verity/issues/2378)) ([4287a7a](https://github.com/Heey-Global/verity/commit/4287a7a46e50a776f8b49a55bf63aec59b6772c9))
* **mockups:** mark screens and end the review from the chat ([#2379](https://github.com/Heey-Global/verity/issues/2379)) ([8bc4cdf](https://github.com/Heey-Global/verity/commit/8bc4cdf273ee3733b60c81fc7b81425936d6de72))
* **projects:** allow one repository to back several projects ([#2377](https://github.com/Heey-Global/verity/issues/2377)) ([fa79ed1](https://github.com/Heey-Global/verity/commit/fa79ed1f1a3ceb8ed850e4945a6e387b9bf630f3))


### Bug Fixes

* **mobile:** append newly active sessions to stable work order ([#2376](https://github.com/Heey-Global/verity/issues/2376)) ([27c44d4](https://github.com/Heey-Global/verity/commit/27c44d4a09afb2f197e33433e008d607eea83d7e))
* **mobile:** calm the Needs you answers and stop one answer locking all ([#2372](https://github.com/Heey-Global/verity/issues/2372)) ([d31e442](https://github.com/Heey-Global/verity/commit/d31e442b35db7276d4b43a7da86e788e440cdaef))
* **mobile:** keep the plan card on screen and answer decisions together ([#2373](https://github.com/Heey-Global/verity/issues/2373)) ([46ebbb8](https://github.com/Heey-Global/verity/commit/46ebbb802d0dc774789d0bf53453ed3c15d1c1a7))

## [1.86.1](https://github.com/Heey-Global/verity/compare/mobile-v1.86.0...mobile-v1.86.1) (2026-11-07)


### Features

* **mobile:** list Wiki, Sources, Tasks and Security under project Content ([#2366](https://github.com/Heey-Global/verity/issues/2366)) ([19db886](https://github.com/Heey-Global/verity/commit/19db886425b96a7e787d13eb67ed0c8baba09018))


### Bug Fixes

* **deps:** update dependency fast-xml-parser to v5.12.0 ([#2362](https://github.com/Heey-Global/verity/issues/2362)) ([dc3bc2f](https://github.com/Heey-Global/verity/commit/dc3bc2fb2ea107fe12e104c1e98c3cef190f9399))
* **mobile:** avoid premature session inquiry errors and excessive polling ([#2368](https://github.com/Heey-Global/verity/issues/2368)) ([648895a](https://github.com/Heey-Global/verity/commit/648895a955d4bfb07227b90282642a3bdbe86de7))
* **mobile:** hide deleted project sessions immediately ([#2367](https://github.com/Heey-Global/verity/issues/2367)) ([70a9673](https://github.com/Heey-Global/verity/commit/70a96730fd5bb1ee7e0e30f3507131a559337f73))
* **mobile:** make the usage ring read from 12 o'clock with a clear pace line ([#2369](https://github.com/Heey-Global/verity/issues/2369)) ([22f5688](https://github.com/Heey-Global/verity/commit/22f5688b8ea4a3418de2f9b139307231a4612c4e))
* **sessions:** refresh pull request status during active turns ([#2371](https://github.com/Heey-Global/verity/issues/2371)) ([2e08681](https://github.com/Heey-Global/verity/commit/2e086813a957d379fc52485deca20240a3baca5f))

## [1.85.3](https://github.com/Heey-Global/verity/compare/mobile-v1.85.2...mobile-v1.85.3) (2026-11-06)


### Bug Fixes

* **egress:** repair automatic Staging host assessment ([#2329](https://github.com/Heey-Global/verity/issues/2329)) ([bbd8fe4](https://github.com/Heey-Global/verity/commit/bbd8fe44b3e02457e1c083670e0e643a1357bb1b))

## [1.85.2](https://github.com/Heey-Global/verity/compare/mobile-v1.85.1...mobile-v1.85.2) (2026-11-06)


### Features

* **mobile:** project tasks on the Overview and Verity's V and panel in the design system ([#2325](https://github.com/Heey-Global/verity/issues/2325)) ([ac461b8](https://github.com/Heey-Global/verity/commit/ac461b855197ffee24c333328760c29954a08fde))


### Bug Fixes

* **mobile:** clear unread markers when opening project chats ([#2323](https://github.com/Heey-Global/verity/issues/2323)) ([6db99a4](https://github.com/Heey-Global/verity/commit/6db99a405a64ed8b94b33a8457571fa239c1abec))

## [1.85.1](https://github.com/Heey-Global/verity/compare/mobile-v1.85.0...mobile-v1.85.1) (2026-11-06)


### Features

* **mobile:** navigable knowledge, Work markers, project security and readable approvals ([#2318](https://github.com/Heey-Global/verity/issues/2318)) ([fa1bc7c](https://github.com/Heey-Global/verity/commit/fa1bc7ca29894a859694353343665b202ed1720e))

## [1.84.8](https://github.com/Heey-Global/verity/compare/mobile-v1.84.7...mobile-v1.84.8) (2026-11-05)


### Features

* **mockups:** add design review rounds before implementation ([#2295](https://github.com/Heey-Global/verity/issues/2295)) ([b77eae1](https://github.com/Heey-Global/verity/commit/b77eae10c57c6cb1564e01e030ae7a917fa3e398))

## [1.84.7](https://github.com/Heey-Global/verity/compare/mobile-v1.84.6...mobile-v1.84.7) (2026-11-05)


### Features

* add Verity's page for cross-project knowledge ([#2289](https://github.com/Heey-Global/verity/issues/2289)) ([4c8d848](https://github.com/Heey-Global/verity/commit/4c8d84820e50a43c1c5b4f213efd28aca3331d16))


### Bug Fixes

* **mobile:** keep overview hooks before loading returns ([#2288](https://github.com/Heey-Global/verity/issues/2288)) ([44a0e11](https://github.com/Heey-Global/verity/commit/44a0e118227ebc0a92a58dd00271c4f298ba089d))

## [1.84.6](https://github.com/Heey-Global/verity/compare/mobile-v1.84.5...mobile-v1.84.6) (2026-11-05)


### Features

* **mobile:** add a project page to the new design preview ([#2277](https://github.com/Heey-Global/verity/issues/2277)) ([2e28b54](https://github.com/Heey-Global/verity/commit/2e28b547bae3874f85e995877a4da9d8dcdbf106))
* **mobile:** show projects as compact cards in the new design ([#2283](https://github.com/Heey-Global/verity/issues/2283)) ([03ee51a](https://github.com/Heey-Global/verity/commit/03ee51aa3052a13ad4543b9983d707f366faeb64))
* **planning:** structured specs and mockups from real app components ([#2279](https://github.com/Heey-Global/verity/issues/2279)) ([1485be0](https://github.com/Heey-Global/verity/commit/1485be00bf71aa08a0d5fbb0293ab606a4f1089b))


### Bug Fixes

* **mobile:** offer newer server releases after host update failure ([#2286](https://github.com/Heey-Global/verity/issues/2286)) ([d99be22](https://github.com/Heey-Global/verity/commit/d99be22a78f48d08f993eac01cfdbc89814eb150))

## [1.84.5](https://github.com/Heey-Global/verity/compare/mobile-v1.84.4...mobile-v1.84.5) (2026-11-05)


### Bug Fixes

* **mobile:** let a device pair again from the unlock screen ([#2270](https://github.com/Heey-Global/verity/issues/2270)) ([11463e7](https://github.com/Heey-Global/verity/commit/11463e75d1d24d737edda934dd5b26a325e84cee))

## [1.84.4](https://github.com/Heey-Global/verity/compare/mobile-v1.84.3...mobile-v1.84.4) (2026-11-05)


### Features

* **mobile:** clarify connection diagnostic tests and recovery ([#2266](https://github.com/Heey-Global/verity/issues/2266)) ([5e43ac7](https://github.com/Heey-Global/verity/commit/5e43ac7c1d7848390a14a4cdba8a52973cb8ef7c))


### Bug Fixes

* **deps:** update dependency kysely to v0.29.8 ([#2268](https://github.com/Heey-Global/verity/issues/2268)) ([b196c30](https://github.com/Heey-Global/verity/commit/b196c302767d52e1339a5b21360c860ed1963e28))
* **deps:** update dependency pdfjs-dist to v6.5.438 ([#2269](https://github.com/Heey-Global/verity/issues/2269)) ([a4de1d3](https://github.com/Heey-Global/verity/commit/a4de1d30ff783d6ca545e139983e6123014fe7b8))
* **egress:** expose retrofit status and recover interrupted renewal ([#2253](https://github.com/Heey-Global/verity/issues/2253)) ([a0c904e](https://github.com/Heey-Global/verity/commit/a0c904eb4aa073c04ab9d37bb6f7caf1246eedc6))
* **knowledge:** clarify unavailable Wiki errors ([#2264](https://github.com/Heey-Global/verity/issues/2264)) ([cd4fdff](https://github.com/Heey-Global/verity/commit/cd4fdffe559809f7b56ef92677bbb854ecfe8aed))
* **server:** bound session deletion and preserve safe deferred cleanup ([#2267](https://github.com/Heey-Global/verity/issues/2267)) ([ab75186](https://github.com/Heey-Global/verity/commit/ab751868fe5f5e9be72af8a12b4f0294db05d3a1))


### Performance Improvements

* **mobile:** isolate unchanged sidebar session wrappers ([#2259](https://github.com/Heey-Global/verity/issues/2259)) ([8830880](https://github.com/Heey-Global/verity/commit/883088001c85b322c522c234e0dc11a0aa412da7))

## [1.84.3](https://github.com/Heey-Global/verity/compare/mobile-v1.84.2...mobile-v1.84.3) (2026-11-04)


### Features

* **meetings:** redesign meeting flow and allow discarding finished meetings ([#2247](https://github.com/Heey-Global/verity/issues/2247)) ([2720f51](https://github.com/Heey-Global/verity/commit/2720f512bf1fcc994934c7e18959e62ad6565bc7))


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/codex-acp to v2.5.0 ([#2235](https://github.com/Heey-Global/verity/issues/2235)) ([b4f075a](https://github.com/Heey-Global/verity/commit/b4f075a5764325d2d73a5dc1a8e8d08f9cacdb27))
* **mobile:** reduce background and diagnostic interaction overhead ([#2248](https://github.com/Heey-Global/verity/issues/2248)) ([f2b16d5](https://github.com/Heey-Global/verity/commit/f2b16d53696712883cc473c1e2d60d1c34b3812e))
* **mobile:** skip detached overview refs during reordering ([#2245](https://github.com/Heey-Global/verity/issues/2245)) ([2f19694](https://github.com/Heey-Global/verity/commit/2f19694316468e3d77a79d45fbdbfe031073402f))
* **mobile:** unify connection diagnostic runs and reports ([#2244](https://github.com/Heey-Global/verity/issues/2244)) ([297399f](https://github.com/Heey-Global/verity/commit/297399fda7512f2642bb44ed5d7afad87dec04da))

## [1.84.2](https://github.com/Heey-Global/verity/compare/mobile-v1.84.1...mobile-v1.84.2) (2026-11-04)


### Features

* **egress:** provision managed control paths and explain readiness ([#2239](https://github.com/Heey-Global/verity/issues/2239)) ([6d23c17](https://github.com/Heey-Global/verity/commit/6d23c1700311f532943f9dad58b9bcaabda8d5d2))
* per-person overview state and dismissible Home items ([#2238](https://github.com/Heey-Global/verity/issues/2238)) ([4dd3914](https://github.com/Heey-Global/verity/commit/4dd391455ed50e86d8454b9db174917a01525999))


### Bug Fixes

* **knowledge:** simplify Wiki navigation and sync notices ([#2242](https://github.com/Heey-Global/verity/issues/2242)) ([c7efb3f](https://github.com/Heey-Global/verity/commit/c7efb3fc2c8f5069f9cfc4639a75e7209af714b1))
* **server:** reduce redundant runner and preview work ([#2243](https://github.com/Heey-Global/verity/issues/2243)) ([bfe65a9](https://github.com/Heey-Global/verity/commit/bfe65a92d80e52dd2596f55b36fabca559323a0c))

## [1.84.1](https://github.com/Heey-Global/verity/compare/mobile-v1.84.0...mobile-v1.84.1) (2026-11-04)


### Features

* **egress:** add destination controls and constrained package paths ([#2227](https://github.com/Heey-Global/verity/issues/2227)) ([96e6bee](https://github.com/Heey-Global/verity/commit/96e6bee6b2baaefd5b38208f4df1c529fbebc524))
* **mobile:** add Home as an inbox behind a preview switch ([#2222](https://github.com/Heey-Global/verity/issues/2222)) ([eacc872](https://github.com/Heey-Global/verity/commit/eacc872449fa1604ee754e32d77f3997e253b0af))


### Bug Fixes

* **deps:** update dependency @fastify/websocket to v11.3.6 ([#2233](https://github.com/Heey-Global/verity/issues/2233)) ([0572f13](https://github.com/Heey-Global/verity/commit/0572f1332ac36601d805da7ff9bf38e8478691a7))
* **deps:** update dependency ws to v8.22.1 ([#2234](https://github.com/Heey-Global/verity/issues/2234)) ([9155441](https://github.com/Heey-Global/verity/commit/9155441041ea49f93552c331ddda59ec7346c4a5))
* **storage:** share project npm caches and reclaim idle cache data ([#2226](https://github.com/Heey-Global/verity/issues/2226)) ([e8d978a](https://github.com/Heey-Global/verity/commit/e8d978ad9bb317d19fb64faf41681f12db49daed))

## [1.83.4](https://github.com/Heey-Global/verity/compare/mobile-v1.83.3...mobile-v1.83.4) (2026-11-03)


### Features

* **egress:** wire global network protection into server starts ([#2192](https://github.com/Heey-Global/verity/issues/2192)) ([6e7c5e2](https://github.com/Heey-Global/verity/commit/6e7c5e222dcb9d12774fd8375cf33977c2510cd9))


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v2.2.0 ([#2200](https://github.com/Heey-Global/verity/issues/2200)) ([2747c6e](https://github.com/Heey-Global/verity/commit/2747c6eddd3c984a235159c9059474a73cc3db42))
* **deps:** update dependency @napi-rs/canvas to v1.1.0 ([#2201](https://github.com/Heey-Global/verity/issues/2201)) ([c057d29](https://github.com/Heey-Global/verity/commit/c057d29216aaf3a3de0600630d0df15780a204f1))
* **diagnostics:** classify invalid recording responses safely ([#2194](https://github.com/Heey-Global/verity/issues/2194)) ([988286e](https://github.com/Heey-Global/verity/commit/988286ed0080ae91fbd5a05137eb848e66b1de2e))
* **self-update:** preserve runtime renewal and reboot recovery ([#2195](https://github.com/Heey-Global/verity/issues/2195)) ([73f240c](https://github.com/Heey-Global/verity/commit/73f240c2969fb13866d0beed81a9677ce76a0c8e))

## [1.83.3](https://github.com/Heey-Global/verity/compare/mobile-v1.83.2...mobile-v1.83.3) (2026-11-02)


### Bug Fixes

* **meetings:** show ongoing recordings on other devices ([#2185](https://github.com/Heey-Global/verity/issues/2185)) ([2b7eb75](https://github.com/Heey-Global/verity/commit/2b7eb754d031bc1f0bbe3b4ff50636a0c33e1dd1))

## [1.83.2](https://github.com/Heey-Global/verity/compare/mobile-v1.83.1...mobile-v1.83.2) (2026-11-02)


### Features

* **knowledge:** remember confirmed project decisions across chats ([#2165](https://github.com/Heey-Global/verity/issues/2165)) ([6b8cc1d](https://github.com/Heey-Global/verity/commit/6b8cc1d16877949f4d957d147e4025f0e5227764))
* **mcp:** discover OAuth and complete native/web sign-ins ([#2160](https://github.com/Heey-Global/verity/issues/2160)) ([d23b893](https://github.com/Heey-Global/verity/commit/d23b893d390210052c61477f08efb84c982c65b2))
* **meetings:** join online meetings from watched Google calendars ([#2167](https://github.com/Heey-Global/verity/issues/2167)) ([b0cd9fe](https://github.com/Heey-Global/verity/commit/b0cd9fec970bb1df48cc405a92e79d188b09af1b))
* **qa:** delegate and supervise project assignments ([#2171](https://github.com/Heey-Global/verity/issues/2171)) ([cb7d6d8](https://github.com/Heey-Global/verity/commit/cb7d6d8f310a2b6a89763968ce40d69b51ef89d2))
* **self-update:** renew host runtime services independently of builder admission ([#2159](https://github.com/Heey-Global/verity/issues/2159)) ([6ff2410](https://github.com/Heey-Global/verity/commit/6ff2410d2b159a4134fb115202c2c9e7583ffa27))


### Bug Fixes

* **ci:** restore session repairs and analyze recurring failures ([#2168](https://github.com/Heey-Global/verity/issues/2168)) ([0a167fa](https://github.com/Heey-Global/verity/commit/0a167fab989fd33724799c7fd279740ff4ae3385))
* **deps:** update agent clis ([#2172](https://github.com/Heey-Global/verity/issues/2172)) ([55d5886](https://github.com/Heey-Global/verity/commit/55d5886f21a777bb8ef36b4eb7008e9d33b31010))


### Performance Improvements

* **mobile:** isolate project group selection updates ([#2169](https://github.com/Heey-Global/verity/issues/2169)) ([3afb866](https://github.com/Heey-Global/verity/commit/3afb866bbc31142885c74c5623e1619acc87c717))

## [1.83.1](https://github.com/Heey-Global/verity/compare/mobile-v1.83.0...mobile-v1.83.1) (2026-11-01)


### Features

* **sandbox:** add elastic memory limits and resilient OOM handling ([#2142](https://github.com/Heey-Global/verity/issues/2142)) ([923158f](https://github.com/Heey-Global/verity/commit/923158f56f4481aef0055a5a7fe506cd4adee739))


### Bug Fixes

* **diagnostics:** preserve safe stop and export failure reasons ([#2147](https://github.com/Heey-Global/verity/issues/2147)) ([daa9c27](https://github.com/Heey-Global/verity/commit/daa9c27788d24312dd07541056874ec4624d741b))

## [1.82.1](https://github.com/Heey-Global/verity/compare/mobile-v1.82.0...mobile-v1.82.1) (2026-10-31)


### Features

* **assistant:** show open scheduling requests of granted projects ([#2112](https://github.com/Heey-Global/verity/issues/2112)) ([32f0f90](https://github.com/Heey-Global/verity/commit/32f0f9035e756ee072ee71d4121aed050597533f))
* **qa:** add bounded CI and release analysis ([#2111](https://github.com/Heey-Global/verity/issues/2111)) ([702760b](https://github.com/Heey-Global/verity/commit/702760bba7c640d680422c37d60753eb6bbd837e))


### Bug Fixes

* **deps:** update agent clis ([#2101](https://github.com/Heey-Global/verity/issues/2101)) ([3bf7784](https://github.com/Heey-Global/verity/commit/3bf77841d552c8d2d49125206776594e744c047e))

## [1.81.1](https://github.com/Heey-Global/verity/compare/mobile-v1.81.0...mobile-v1.81.1) (2026-10-30)


### Features

* **scheduling:** offer meeting times through booking links ([#2080](https://github.com/Heey-Global/verity/issues/2080)) ([b06f9e9](https://github.com/Heey-Global/verity/commit/b06f9e91b7b46c7e107b33ce1f2a33a095d07957))


### Bug Fixes

* **lint:** bound memory and reuse dependency-aware results ([#2084](https://github.com/Heey-Global/verity/issues/2084)) ([293839c](https://github.com/Heey-Global/verity/commit/293839c5f6c73fda508e8207c45aa132eb9bf748))
* **mobile:** clear keyboard gap after interrupted opening ([#2086](https://github.com/Heey-Global/verity/issues/2086)) ([9dc532d](https://github.com/Heey-Global/verity/commit/9dc532d78b3d26d94f47cef4713a6a8f67c65120))
* **mobile:** keep iPhone sessions single-pane across rotation ([#2087](https://github.com/Heey-Global/verity/issues/2087)) ([40ab27f](https://github.com/Heey-Global/verity/commit/40ab27f074f073dcf351a7bcc4480bc9c60a0c82))

## [1.80.5](https://github.com/Heey-Global/verity/compare/mobile-v1.80.4...mobile-v1.80.5) (2026-10-29)


### Features

* **backup:** add mobile setup and enable provisioned backups ([#2053](https://github.com/Heey-Global/verity/issues/2053)) ([df75b9a](https://github.com/Heey-Global/verity/commit/df75b9aa2a18bc118c5d2429183618db3cbd2a99))


### Bug Fixes

* **sessions:** serialize consecutive deletions and bound lint memory ([#2056](https://github.com/Heey-Global/verity/issues/2056)) ([0add0d1](https://github.com/Heey-Global/verity/commit/0add0d19e627d79b9eb2f91ebba0a13990b724aa))

## [1.80.4](https://github.com/Heey-Global/verity/compare/mobile-v1.80.3...mobile-v1.80.4) (2026-10-29)


### Features

* **assistant:** add the Verity assistant as a Verity Control function ([#2048](https://github.com/Heey-Global/verity/issues/2048)) ([2a1fd31](https://github.com/Heey-Global/verity/commit/2a1fd319d3e0bd3db35a8ac4eb1a93708d878a7b))
* **logs:** list individual audit and system events ([#2052](https://github.com/Heey-Global/verity/issues/2052)) ([be666a4](https://github.com/Heey-Global/verity/commit/be666a482aaf6420c1dc9e57a82d30a0217af25e))
* **qa:** add opt-in CI supervision and repair coordination ([#2040](https://github.com/Heey-Global/verity/issues/2040)) ([0ccdfbf](https://github.com/Heey-Global/verity/commit/0ccdfbf17a7723aef3936fc4c0ee4d1fd6859447))


### Bug Fixes

* **mobile:** distinguish missing sessions in history errors ([#2050](https://github.com/Heey-Global/verity/issues/2050)) ([828d19c](https://github.com/Heey-Global/verity/commit/828d19c2463bb9079e287714481ca4a6a18b3602))
* **mobile:** improve task microphone gestures and docking ([#2034](https://github.com/Heey-Global/verity/issues/2034)) ([b2afa35](https://github.com/Heey-Global/verity/commit/b2afa35b2df8a738cd3e208b78693f1c09a00bcc))
* **mobile:** preserve selection evidence in diagnostic exports ([#2051](https://github.com/Heey-Global/verity/issues/2051)) ([60b8fb9](https://github.com/Heey-Global/verity/commit/60b8fb940a35b703085cb469f2f147a84aa82495))

## [1.80.3](https://github.com/Heey-Global/verity/compare/mobile-v1.80.2...mobile-v1.80.3) (2026-10-29)


### Features

* **logs:** link build diagnostics with audit and system logs ([#2031](https://github.com/Heey-Global/verity/issues/2031)) ([8f3a05e](https://github.com/Heey-Global/verity/commit/8f3a05ea6a93ed4036ce20eae7a34f7156d7a5be))
* **mobile:** add selection scheduling diagnostics ([#2023](https://github.com/Heey-Global/verity/issues/2023)) ([86c07c2](https://github.com/Heey-Global/verity/commit/86c07c25975201ecb8ad7aea006240639a337f3b))


### Bug Fixes

* **settings:** refine feature order and simplify footer ([#2021](https://github.com/Heey-Global/verity/issues/2021)) ([8fe5dc8](https://github.com/Heey-Global/verity/commit/8fe5dc8e8a9bb5a8f62259ad59550ab2a788dfb3))

## [1.80.2](https://github.com/Heey-Global/verity/compare/mobile-v1.80.1...mobile-v1.80.2) (2026-10-28)


### Features

* **backup:** add encrypted local backups and installer recovery ([#1975](https://github.com/Heey-Global/verity/issues/1975)) ([6d5bc40](https://github.com/Heey-Global/verity/commit/6d5bc40184649e6eeb47f0d519a4ef1e36558379))


### Bug Fixes

* **history:** recover oversized events in bounded chunks ([#2007](https://github.com/Heey-Global/verity/issues/2007)) ([91411a7](https://github.com/Heey-Global/verity/commit/91411a70ccf61236f8171e092f29393717c2fa3b))
* **settings:** group features and app administration settings ([#2005](https://github.com/Heey-Global/verity/issues/2005)) ([82332ff](https://github.com/Heey-Global/verity/commit/82332ffe4eccf6517fc3777c789e070eba41dcb0))

## [1.80.1](https://github.com/Heey-Global/verity/compare/mobile-v1.80.0...mobile-v1.80.1) (2026-10-27)


### Features

* **audit:** add administrator logs for project image operations ([#1977](https://github.com/Heey-Global/verity/issues/1977)) ([3ef0ba7](https://github.com/Heey-Global/verity/commit/3ef0ba792b9ca14728e8df2effac2362c12d9a2a))
* **server:** derive a meeting result after a live meeting ends ([#1978](https://github.com/Heey-Global/verity/issues/1978)) ([06aa780](https://github.com/Heey-Global/verity/commit/06aa780a57f9b478f70143b1319b7a3d9b667759))


### Bug Fixes

* **mobile:** steady the iPad meeting column before and during the transcript ([#1972](https://github.com/Heey-Global/verity/issues/1972)) ([b665b63](https://github.com/Heey-Global/verity/commit/b665b636e5a19440ca61e4284582c115c53c8bdf))
* **server:** revalidate execution and provider authority ([#1971](https://github.com/Heey-Global/verity/issues/1971)) ([ceb7048](https://github.com/Heey-Global/verity/commit/ceb7048d36f2d5bb0ee542e45e4d5ceca04ac4dd))
* **web:** render inline images and readable code blocks ([#1973](https://github.com/Heey-Global/verity/issues/1973)) ([53e9e16](https://github.com/Heey-Global/verity/commit/53e9e165b648dba575b2a3f6ed8d9e54a3b460f2))

## [1.79.3](https://github.com/Heey-Global/verity/compare/mobile-v1.79.2...mobile-v1.79.3) (2026-10-26)


### Bug Fixes

* **deps:** update agent clis ([#1940](https://github.com/Heey-Global/verity/issues/1940)) ([6e6280b](https://github.com/Heey-Global/verity/commit/6e6280b9997e80c7cd27e0af69d3be34672073ef))

## [1.79.2](https://github.com/Heey-Global/verity/compare/mobile-v1.79.1...mobile-v1.79.2) (2026-10-26)


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v2.0.1 ([#1922](https://github.com/Heey-Global/verity/issues/1922)) ([37270b9](https://github.com/Heey-Global/verity/commit/37270b91b56b5abe17e9d26acaeeda1f6c48ddb0))
* **deps:** update dependency expo-server-sdk to v8 ([#1925](https://github.com/Heey-Global/verity/issues/1925)) ([d792523](https://github.com/Heey-Global/verity/commit/d792523f7012482160477274d6f78e8b49880a87))
* **vulnerabilities:** group findings and overview counts by package ([#1929](https://github.com/Heey-Global/verity/issues/1929)) ([d1fb6b4](https://github.com/Heey-Global/verity/commit/d1fb6b49accd6b727aad557651a38613ce86c557))

## [1.79.1](https://github.com/Heey-Global/verity/compare/mobile-v1.79.0...mobile-v1.79.1) (2026-10-25)


### Features

* **documents:** publish session documents automatically without Git ([#1841](https://github.com/Heey-Global/verity/issues/1841)) ([3f99d75](https://github.com/Heey-Global/verity/commit/3f99d75647ab06e319d122058a170773f965d693))


### Bug Fixes

* **merge:** respect credential permissions and prevent unsafe repair turns ([#1900](https://github.com/Heey-Global/verity/issues/1900)) ([d11ae75](https://github.com/Heey-Global/verity/commit/d11ae754228e2bfc4bd47c908e9aa0e22f22227e))
* **mobile:** defer auxiliary session catalog requests ([#1913](https://github.com/Heey-Global/verity/issues/1913)) ([be4c235](https://github.com/Heey-Global/verity/commit/be4c235d21bd438b1db0d5cd8f2349fc097bfa54))
* **mobile:** frame Google account choices as tappable rows ([#1911](https://github.com/Heey-Global/verity/issues/1911)) ([1823178](https://github.com/Heey-Global/verity/commit/18231780049446e08286094c9aa7837e236b0e29))
* **mobile:** invalidate Google actions when leaving a chat ([#1916](https://github.com/Heey-Global/verity/issues/1916)) ([4711bdf](https://github.com/Heey-Global/verity/commit/4711bdffa83af7bfa02e155cb01b09c68f916213))
* **mobile:** preserve text field focus when showing focus shadow ([#1914](https://github.com/Heey-Global/verity/issues/1914)) ([8d1ea99](https://github.com/Heey-Global/verity/commit/8d1ea994b6eb43f1d52bf6d7e994ec9214f458d5))
* **mobile:** restore connection provider icons and consistent statuses ([#1915](https://github.com/Heey-Global/verity/issues/1915)) ([767b852](https://github.com/Heey-Global/verity/commit/767b85289b1c4ff60c208383b8faf5bee5822c6c))
* **mobile:** restrict scroll reports to diagnostic recording ([#1908](https://github.com/Heey-Global/verity/issues/1908)) ([1b43130](https://github.com/Heey-Global/verity/commit/1b43130cdf9d69e932a90624fd0ecb0a76340502))

## [1.77.6](https://github.com/Heey-Global/verity/compare/mobile-v1.77.5...mobile-v1.77.6) (2026-10-24)


### Features

* **mobile:** attribute auxiliary requests and native invocation timing ([#1871](https://github.com/Heey-Global/verity/issues/1871)) ([d636f3c](https://github.com/Heey-Global/verity/commit/d636f3cec564d343337db3d720dc79caa3e7ba76))


### Bug Fixes

* **security:** classify and group vulnerability scan findings ([#1870](https://github.com/Heey-Global/verity/issues/1870)) ([d55f2bf](https://github.com/Heey-Global/verity/commit/d55f2bfb3d7f189dbf7f83d82efdcae50c3e0b9b))

## [1.77.5](https://github.com/Heey-Global/verity/compare/mobile-v1.77.4...mobile-v1.77.5) (2026-10-24)


### Bug Fixes

* **deps:** patch body-parser and ctutils vulnerabilities ([#1866](https://github.com/Heey-Global/verity/issues/1866)) ([3cf1c65](https://github.com/Heey-Global/verity/commit/3cf1c65e20978b8035f00d66767f68e7394c7b8e))
* **mobile:** preserve recording arming after admission completes ([#1865](https://github.com/Heey-Global/verity/issues/1865)) ([d2d9814](https://github.com/Heey-Global/verity/commit/d2d98140930e4b48cc3b1f733720953bcc2529b4))

## [1.77.4](https://github.com/Heey-Global/verity/compare/mobile-v1.77.3...mobile-v1.77.4) (2026-10-24)


### Features

* **security:** expose scoped vulnerability scans to agents ([#1854](https://github.com/Heey-Global/verity/issues/1854)) ([6e789f9](https://github.com/Heey-Global/verity/commit/6e789f95e655d1bb77104b38cb2096208c00cdcb))


### Bug Fixes

* **mobile:** expose local connection test failure receipts ([#1860](https://github.com/Heey-Global/verity/issues/1860)) ([8d6cbe2](https://github.com/Heey-Global/verity/commit/8d6cbe24d871efa7250bab6518d10a0344b2b272))

## [1.77.3](https://github.com/Heey-Global/verity/compare/mobile-v1.77.2...mobile-v1.77.3) (2026-10-24)


### Bug Fixes

* **deps:** use patched zod in Expo CLI ([#1848](https://github.com/Heey-Global/verity/issues/1848)) ([e85a5d8](https://github.com/Heey-Global/verity/commit/e85a5d87d0b5388e753c041d0dcd2e8fa18b43d3))

## [1.77.2](https://github.com/Heey-Global/verity/compare/mobile-v1.77.1...mobile-v1.77.2) (2026-10-24)


### Features

* **diagnostics:** add selected recording admission and bounded attempt ([#1831](https://github.com/Heey-Global/verity/issues/1831)) ([0f29617](https://github.com/Heey-Global/verity/commit/0f29617d2659eacc68f36dd30df86b70cd8772fb))
* **mobile:** expose bounded selected connection test ([#1840](https://github.com/Heey-Global/verity/issues/1840)) ([46a2709](https://github.com/Heey-Global/verity/commit/46a270964e222c5f49e92adefe4e6e7ee4e6ef6a))
* **security:** improve vulnerability indicators and scan lifecycle ([#1828](https://github.com/Heey-Global/verity/issues/1828)) ([079ec9f](https://github.com/Heey-Global/verity/commit/079ec9f7258b44b7c938f577e602e79643e4f62e))


### Bug Fixes

* **deps:** bump fast-uri ([#1844](https://github.com/Heey-Global/verity/issues/1844)) ([3837025](https://github.com/Heey-Global/verity/commit/38370259a8c5677f3d2cc1b9fc15f42bac9a5ede))
* **deps:** update dependency @napi-rs/canvas to v1.0.12 ([#1836](https://github.com/Heey-Global/verity/issues/1836)) ([2beb867](https://github.com/Heey-Global/verity/commit/2beb867c05001019ebdd3dd601431db9c745828c))
* **forgejo:** isolate session credentials and authenticate worktree fetches ([#1839](https://github.com/Heey-Global/verity/issues/1839)) ([f29de54](https://github.com/Heey-Global/verity/commit/f29de54691ca4a59ba881341727856a6bf00e5e2))

## [1.77.1](https://github.com/Heey-Global/verity/compare/mobile-v1.77.0...mobile-v1.77.1) (2026-10-23)


### Features

* **mobile:** calmer update progress and channel settings in the header ([#1823](https://github.com/Heey-Global/verity/issues/1823)) ([fd3529d](https://github.com/Heey-Global/verity/commit/fd3529dd1db2c50903589af9df6124e97234d187))
* **security:** integrate scan UI and harden release handoff ([#1824](https://github.com/Heey-Global/verity/issues/1824)) ([b7870c1](https://github.com/Heey-Global/verity/commit/b7870c1a4fa840e3736e8c6e49f669f628e03474))


### Bug Fixes

* **mobile:** compact meters and session rows in narrow split views ([#1827](https://github.com/Heey-Global/verity/issues/1827)) ([c65b476](https://github.com/Heey-Global/verity/commit/c65b476c8050905282e9450dbd280a3c47919cdc))

## [1.76.1](https://github.com/Heey-Global/verity/compare/mobile-v1.76.0...mobile-v1.76.1) (2026-10-23)


### Features

* **forgejo:** integrate connections and mobile repository workflows ([#1805](https://github.com/Heey-Global/verity/issues/1805)) ([5ebd077](https://github.com/Heey-Global/verity/commit/5ebd0778c995deb3be62dc424b7e980381fa6886))
* **mobile:** let the update banner be dismissed until the next version ([#1807](https://github.com/Heey-Global/verity/issues/1807)) ([2b33ccd](https://github.com/Heey-Global/verity/commit/2b33ccda610b3849379025979990e0e39480f6dd))
* **mobile:** show app updates next to server updates ([#1806](https://github.com/Heey-Global/verity/issues/1806)) ([ea7fdf0](https://github.com/Heey-Global/verity/commit/ea7fdf07d401298c1801c2eb25f5ac237741bea2))


### Bug Fixes

* **deps:** update agent clis ([#1800](https://github.com/Heey-Global/verity/issues/1800)) ([ad920df](https://github.com/Heey-Global/verity/commit/ad920dff37bd82e9b3dc5e2016c35d8dabe9f511))
* **deps:** update dependency @agentclientprotocol/sdk to v2 ([#1801](https://github.com/Heey-Global/verity/issues/1801)) ([f3eda1d](https://github.com/Heey-Global/verity/commit/f3eda1d442dfba91f8e585c2408ca8ead307424b))
* **mobile:** show up to date on the installed row and drop the generation counter ([#1804](https://github.com/Heey-Global/verity/issues/1804)) ([19e5a33](https://github.com/Heey-Global/verity/commit/19e5a33dbb661aeb85bc08fcd45ebe5b6e16c366))

## [1.75.2](https://github.com/Heey-Global/verity/compare/mobile-v1.75.1...mobile-v1.75.2) (2026-10-22)


### Features

* **updates:** recover stuck updates from the app ([#1768](https://github.com/Heey-Global/verity/issues/1768)) ([699be3a](https://github.com/Heey-Global/verity/commit/699be3ad1a7d2e013989441f574de1b3390752af))


### Bug Fixes

* **github:** guard PR creation against session branch mismatches ([#1777](https://github.com/Heey-Global/verity/issues/1777)) ([0526fbc](https://github.com/Heey-Global/verity/commit/0526fbca33f26165dfaf214a8e39272012ad551b))

## [1.75.1](https://github.com/Heey-Global/verity/compare/mobile-v1.75.0...mobile-v1.75.1) (2026-10-21)


### Bug Fixes

* **mobile:** build the new-meeting screen from the design system ([#1763](https://github.com/Heey-Global/verity/issues/1763)) ([3b79f18](https://github.com/Heey-Global/verity/commit/3b79f185c793a68436733dffb80568ec9eb6079c))

## [1.74.3](https://github.com/Heey-Global/verity/compare/mobile-v1.74.2...mobile-v1.74.3) (2026-10-20)


### Bug Fixes

* **github:** explain and recover missing commit-status permissions ([#1737](https://github.com/Heey-Global/verity/issues/1737)) ([2a2b781](https://github.com/Heey-Global/verity/commit/2a2b7813df93f27a68b92123b3399fe9492545d9))
* **mobile:** remove the load earlier history button ([#1735](https://github.com/Heey-Global/verity/issues/1735)) ([18836c5](https://github.com/Heey-Global/verity/commit/18836c5860631eb2d8fc3b460b1593e2c25aecdc))

## [1.74.2](https://github.com/Heey-Global/verity/compare/mobile-v1.74.1...mobile-v1.74.2) (2026-10-19)


### Bug Fixes

* **deps:** update agent clis ([#1711](https://github.com/Heey-Global/verity/issues/1711)) ([55547b0](https://github.com/Heey-Global/verity/commit/55547b0f8a21c8d5abd420466c968fda8f847697))
* **mobile:** remove session settings header menu ([#1714](https://github.com/Heey-Global/verity/issues/1714)) ([8cd1166](https://github.com/Heey-Global/verity/commit/8cd116602dee1804cb8ed61faf513e3193e9ebf0))

## [1.74.1](https://github.com/Heey-Global/verity/compare/mobile-v1.74.0...mobile-v1.74.1) (2026-10-19)


### Features

* **website:** open the homepage with the three promises behind the headline ([#1694](https://github.com/Heey-Global/verity/issues/1694)) ([6425fd8](https://github.com/Heey-Global/verity/commit/6425fd8248da152e4d015497065e5ce229649e79))


### Bug Fixes

* **deps:** update dependency sanitize-html to v2.18.1 ([#1699](https://github.com/Heey-Global/verity/issues/1699)) ([580d818](https://github.com/Heey-Global/verity/commit/580d81843ffd9f054e4c0a5bc8ca61babb6d5199))
* **mobile:** bound session history loading and expose recovery ([#1713](https://github.com/Heey-Global/verity/issues/1713)) ([023feee](https://github.com/Heey-Global/verity/commit/023feee98ea28d75ba78d6ea292717714f8e34a3))
* **mobile:** keep the web app alive on plain-http origins without randomUUID ([#1705](https://github.com/Heey-Global/verity/issues/1705)) ([974b52b](https://github.com/Heey-Global/verity/commit/974b52bc3898ba30d8f4125650bde9fc4bbd055d))

## [1.72.5](https://github.com/Heey-Global/verity/compare/mobile-v1.72.4...mobile-v1.72.5) (2026-10-16)


### Features

* **website:** render product images from the app and rebuild the homepage ([#1657](https://github.com/Heey-Global/verity/issues/1657)) ([79eac56](https://github.com/Heey-Global/verity/commit/79eac56417ef70c019c71a18f401f5e1666b9c23))


### Bug Fixes

* **deps:** update dependency zod to v4.6.7 ([#1661](https://github.com/Heey-Global/verity/issues/1661)) ([c253e3d](https://github.com/Heey-Global/verity/commit/c253e3d70851ff52832e486d89ee8d2064467f1d))

## [1.72.4](https://github.com/Heey-Global/verity/compare/mobile-v1.72.3...mobile-v1.72.4) (2026-10-16)


### Bug Fixes

* **mobile:** preserve recording preparation failures and partial exports ([#1663](https://github.com/Heey-Global/verity/issues/1663)) ([f5f63d0](https://github.com/Heey-Global/verity/commit/f5f63d057b1e619546ea694b2aeeea32196ee523))

## [1.72.3](https://github.com/Heey-Global/verity/compare/mobile-v1.72.2...mobile-v1.72.3) (2026-10-15)


### Features

* **google:** support multiple accounts across Workspace ([#1654](https://github.com/Heey-Global/verity/issues/1654)) ([064049f](https://github.com/Heey-Global/verity/commit/064049f0353b04d87565deb41b3558b4b0772b1a))


### Bug Fixes

* **deps:** update dependency zod to v4.6.6 ([#1648](https://github.com/Heey-Global/verity/issues/1648)) ([b29dffc](https://github.com/Heey-Global/verity/commit/b29dffc9ccf5011dffc3c51ed840bcfac325fffb))

## [1.72.2](https://github.com/Heey-Global/verity/compare/mobile-v1.72.1...mobile-v1.72.2) (2026-10-14)


### Bug Fixes

* **diagnostics:** capture selected sessions with fresh readiness ([#1639](https://github.com/Heey-Global/verity/issues/1639)) ([40e9194](https://github.com/Heey-Global/verity/commit/40e9194ff92ceecc7ff94e030fe60387eb1aa777))

## [1.72.1](https://github.com/Heey-Global/verity/compare/mobile-v1.72.0...mobile-v1.72.1) (2026-10-14)


### Features

* **diagnostics:** verify versioned socket evidence exports ([#1634](https://github.com/Heey-Global/verity/issues/1634)) ([77d5f7a](https://github.com/Heey-Global/verity/commit/77d5f7a04aaede29450da93b9a9ed4b14c3ef109))

## [1.69.1](https://github.com/Heey-Global/verity/compare/mobile-v1.69.0...mobile-v1.69.1) (2026-10-13)


### Bug Fixes

* **web:** support CSS-variable theme colors in tint() ([#1582](https://github.com/Heey-Global/verity/issues/1582)) ([f4a67a5](https://github.com/Heey-Global/verity/commit/f4a67a5a0381175b1771c6a79f907976cabd3202))

## [1.68.4](https://github.com/Heey-Global/verity/compare/mobile-v1.68.3...mobile-v1.68.4) (2026-10-12)


### Features

* **preview:** inject alias-bound secrets into managed servers ([#1565](https://github.com/Heey-Global/verity/issues/1565)) ([ca26935](https://github.com/Heey-Global/verity/commit/ca269359a1adbdc341fc3a7e5518861d0f636ddb))

## [1.68.3](https://github.com/Heey-Global/verity/compare/mobile-v1.68.2...mobile-v1.68.3) (2026-10-12)


### Performance Improvements

* **mobile:** reduce session startup and sidebar render work ([#1559](https://github.com/Heey-Global/verity/issues/1559)) ([83f83e5](https://github.com/Heey-Global/verity/commit/83f83e564fdd2558ad7f1c2e2c01a8e0031a4c32))

## [1.68.2](https://github.com/Heey-Global/verity/compare/mobile-v1.68.1...mobile-v1.68.2) (2026-10-12)


### Features

* **diagnostics:** record bounded socket and receiver state ([#1557](https://github.com/Heey-Global/verity/issues/1557)) ([a0839a2](https://github.com/Heey-Global/verity/commit/a0839a208d4eea1c266f5d5cc272176308dd86da))


### Bug Fixes

* **mobile:** restore red attention colors ([#1554](https://github.com/Heey-Global/verity/issues/1554)) ([ecd42c3](https://github.com/Heey-Global/verity/commit/ecd42c36a75b37ef7b67bd25a212675788f984c7))
* **session:** retry model capacity failures with system notices ([#1553](https://github.com/Heey-Global/verity/issues/1553)) ([42395f9](https://github.com/Heey-Global/verity/commit/42395f93ee87c0407212d6164242cbc64cad133e))

## [1.68.1](https://github.com/Heey-Global/verity/compare/mobile-v1.68.0...mobile-v1.68.1) (2026-10-12)


### Features

* **diagnostics:** coordinate App, Core and Uplink recording ([#1546](https://github.com/Heey-Global/verity/issues/1546)) ([fb53784](https://github.com/Heey-Global/verity/commit/fb53784db2be914f711058205f32bdd36c5311d0))

## [1.67.1](https://github.com/Heey-Global/verity/compare/mobile-v1.67.0...mobile-v1.67.1) (2026-10-12)


### Features

* **mobile:** add the design-system building blocks ([#1542](https://github.com/Heey-Global/verity/issues/1542)) ([4afbb49](https://github.com/Heey-Global/verity/commit/4afbb49b81ed4bca6d10fc2ed72cf85323ac6592))
* **mobile:** adopt the design-system palette ([#1535](https://github.com/Heey-Global/verity/issues/1535)) ([7bc0fe5](https://github.com/Heey-Global/verity/commit/7bc0fe5844eb6d02a68fda0c5335ccc23c82e226))
* **mobile:** set type in Inter with the design-system type styles ([#1536](https://github.com/Heey-Global/verity/issues/1536)) ([5b00966](https://github.com/Heey-Global/verity/commit/5b00966a6355c5095574da021cf38795136f9e7c))


### Bug Fixes

* **deps:** update agent clis ([#1534](https://github.com/Heey-Global/verity/issues/1534)) ([4f6a6a8](https://github.com/Heey-Global/verity/commit/4f6a6a8f83caadf636484671b4f7ebe04760cf84))
* **deps:** update dependency @fastify/compress to v9.2.1 ([#1531](https://github.com/Heey-Global/verity/issues/1531)) ([5691c79](https://github.com/Heey-Global/verity/commit/5691c79150cab6de855e631e3c8112f157d09f62))
* **deps:** update dependency @fastify/rate-limit to v11.2.1 ([#1532](https://github.com/Heey-Global/verity/issues/1532)) ([9f378dc](https://github.com/Heey-Global/verity/commit/9f378dcf5b04817d1c1e6960a0ed44513dd2bb5d))
* **mobile:** avoid direct request scheduling waits ([#1541](https://github.com/Heey-Global/verity/issues/1541)) ([7c25425](https://github.com/Heey-Global/verity/commit/7c25425aa2bde8249fe023b4a64c6b309672182b))

## [1.66.5](https://github.com/Heey-Global/verity/compare/mobile-v1.66.4...mobile-v1.66.5) (2026-10-11)


### Bug Fixes

* **mobile:** prevent session keyboard padding from being overwritten ([#1514](https://github.com/Heey-Global/verity/issues/1514)) ([63d7485](https://github.com/Heey-Global/verity/commit/63d74851974e7d4e319c464002b0d85465ec0ba0))

## [1.66.4](https://github.com/Heey-Global/verity/compare/mobile-v1.66.3...mobile-v1.66.4) (2026-10-11)


### Bug Fixes

* **deps:** update agent clis ([#1506](https://github.com/Heey-Global/verity/issues/1506)) ([086c5b3](https://github.com/Heey-Global/verity/commit/086c5b3654ee71be20c0b6f1c9fb04e5d7d21f04))

## [1.66.3](https://github.com/Heey-Global/verity/compare/mobile-v1.66.2...mobile-v1.66.3) (2026-10-11)


### Features

* **mobile:** export Remote Control CI test inputs ([#1507](https://github.com/Heey-Global/verity/issues/1507)) ([58adde4](https://github.com/Heey-Global/verity/commit/58adde41ba272710c588638e68ce43f0ba7bd656))

## [1.66.2](https://github.com/Heey-Global/verity/compare/mobile-v1.66.1...mobile-v1.66.2) (2026-10-10)


### Bug Fixes

* **mobile:** correct session keyboard visibility and overlap ([#1495](https://github.com/Heey-Global/verity/issues/1495)) ([7a22ff0](https://github.com/Heey-Global/verity/commit/7a22ff079eede32b186fcd5cfb0aa403fb80c71c))
* **mobile:** correlate touch diagnostics and expose route waits ([#1496](https://github.com/Heey-Global/verity/issues/1496)) ([9868bd8](https://github.com/Heey-Global/verity/commit/9868bd8c57e915dc5e0b637ed628dfe02e54fe74))

## [1.66.1](https://github.com/Heey-Global/verity/compare/mobile-v1.66.0...mobile-v1.66.1) (2026-10-10)


### Features

* **tasks:** streamline spoken capture and scope agent tasks to sessions ([#1472](https://github.com/Heey-Global/verity/issues/1472)) ([5b430ac](https://github.com/Heey-Global/verity/commit/5b430ac30ced9d7f2cf28f2c283a8c81cc7495f0))


### Bug Fixes

* **mobile:** avoid white screen during OTA reload ([#1473](https://github.com/Heey-Global/verity/issues/1473)) ([eb28e19](https://github.com/Heey-Global/verity/commit/eb28e19b8ca335fdcd12dfe363bb273b5c886390))
* **mobile:** isolate chat rendering from unrelated interaction updates ([#1478](https://github.com/Heey-Global/verity/issues/1478)) ([da99368](https://github.com/Heey-Global/verity/commit/da9936804014ece4299a9012cf2013ace11634bd))
* **session:** stop agent output and activity immediately ([#1480](https://github.com/Heey-Global/verity/issues/1480)) ([d80d19d](https://github.com/Heey-Global/verity/commit/d80d19dde17ce76566bea62abc0945367bafe1ea))


### Performance Improvements

* **mobile:** coordinate activity and preview refreshes ([#1482](https://github.com/Heey-Global/verity/issues/1482)) ([33467d6](https://github.com/Heey-Global/verity/commit/33467d67d4aa14e9de0444fffe7513c0b2f4ec38))
* **mobile:** retain unchanged overview row snapshots ([#1481](https://github.com/Heey-Global/verity/issues/1481)) ([bea26a2](https://github.com/Heey-Global/verity/commit/bea26a2fddacfec1d295bb3c94c5cba93bdf7776))
* **mobile:** share task capture and overview context ([#1483](https://github.com/Heey-Global/verity/issues/1483)) ([c2f5247](https://github.com/Heey-Global/verity/commit/c2f524752dad8702a271d8ae0f2030f81b7b74ef))

## [1.65.2](https://github.com/Heey-Global/verity/compare/mobile-v1.65.1...mobile-v1.65.2) (2026-10-09)


### Bug Fixes

* **mobile:** record connection tests from a fresh tunnel ([#1449](https://github.com/Heey-Global/verity/issues/1449)) ([1d97933](https://github.com/Heey-Global/verity/commit/1d9793383956bfc339d478fff901084d661a4a40))

## [1.65.1](https://github.com/Heey-Global/verity/compare/mobile-v1.65.0...mobile-v1.65.1) (2026-10-09)


### Bug Fixes

* **mobile:** distinguish connection recording export failures ([#1446](https://github.com/Heey-Global/verity/issues/1446)) ([df98937](https://github.com/Heey-Global/verity/commit/df98937c01e522a0ef65e030e4955bd25fc25ed2))

## [1.64.1](https://github.com/Heey-Global/verity/compare/mobile-v1.64.0...mobile-v1.64.1) (2026-10-09)


### Bug Fixes

* **mobile:** preserve session switch readiness diagnostics ([#1438](https://github.com/Heey-Global/verity/issues/1438)) ([396c63f](https://github.com/Heey-Global/verity/commit/396c63fb7b72e5914dc25a0fde88ce4fc9a71815))

## [1.63.1](https://github.com/Heey-Global/verity/compare/mobile-v1.63.0...mobile-v1.63.1) (2026-10-09)


### Features

* **agent:** add verity_app_help tool with shared app help catalog ([#1415](https://github.com/Heey-Global/verity/issues/1415)) ([3db7e07](https://github.com/Heey-Global/verity/commit/3db7e0774cf3254c98212096d8612ba34ba2f7d1))


### Bug Fixes

* **deps:** update agent clis ([#1403](https://github.com/Heey-Global/verity/issues/1403)) ([abcecd4](https://github.com/Heey-Global/verity/commit/abcecd426c58d144b9e31859086295fe28295598))
* **mobile:** skip unmounted issue refs during gesture hit testing ([#1424](https://github.com/Heey-Global/verity/issues/1424)) ([3607faa](https://github.com/Heey-Global/verity/commit/3607faa1dbf868cd1ce0a1ef2f368356cc14a680))

## [1.62.1](https://github.com/Heey-Global/verity/compare/mobile-v1.62.0...mobile-v1.62.1) (2026-10-09)


### Bug Fixes

* **mobile:** defer initial history paging and measure render work ([#1397](https://github.com/Heey-Global/verity/issues/1397)) ([205ec2b](https://github.com/Heey-Global/verity/commit/205ec2b71d24960e7e371b5d6e8e4ec1315500a3))
* **mobile:** simplify PR waiting button and slow its indicator ([#1399](https://github.com/Heey-Global/verity/issues/1399)) ([458b29a](https://github.com/Heey-Global/verity/commit/458b29aa5ab06b375d2c33d7a410f1a7b51c9788))

## [1.60.3](https://github.com/Heey-Global/verity/compare/mobile-v1.60.2...mobile-v1.60.3) (2026-10-08)


### Bug Fixes

* **mobile:** save agent settings without shifting the screen ([#1372](https://github.com/Heey-Global/verity/issues/1372)) ([2ffddcc](https://github.com/Heey-Global/verity/commit/2ffddccad44e7aadcb8d7fb10601c055e0d06816))

## [1.60.2](https://github.com/Heey-Global/verity/compare/mobile-v1.60.1...mobile-v1.60.2) (2026-10-08)


### Features

* **mobile:** add bounded interaction timing diagnostics ([#1365](https://github.com/Heey-Global/verity/issues/1365)) ([c8e0135](https://github.com/Heey-Global/verity/commit/c8e01355f1aebf5d0388ae85d253decf8709cb53))
* **models:** replace Haiku 4.5 with Haiku 5.5 ([#1363](https://github.com/Heey-Global/verity/issues/1363)) ([ee15eab](https://github.com/Heey-Global/verity/commit/ee15eabd94e5ad6b3aa24e2dabf333ce02864583))


### Bug Fixes

* **mobile:** keep task dictation active until save ([#1366](https://github.com/Heey-Global/verity/issues/1366)) ([db031c9](https://github.com/Heey-Global/verity/commit/db031c94c58a7b9e036fef58fd19ec0d10a3d165))
* **mobile:** show feedback while starting task sessions ([#1369](https://github.com/Heey-Global/verity/issues/1369)) ([c7a148f](https://github.com/Heey-Global/verity/commit/c7a148f2c7a2776c23935d181bc3885f345547b8))
* **planning:** unify plan approval and label accepted proposals ([#1352](https://github.com/Heey-Global/verity/issues/1352)) ([6a53a3a](https://github.com/Heey-Global/verity/commit/6a53a3a6b41832a61816f073790cf86c30e45df5))
* **sessions:** append new sessions after manual ordering ([#1368](https://github.com/Heey-Global/verity/issues/1368)) ([a68e149](https://github.com/Heey-Global/verity/commit/a68e1497c42618efeff7013dc1045853827b397a))

## [1.60.1](https://github.com/Heey-Global/verity/compare/mobile-v1.60.0...mobile-v1.60.1) (2026-10-08)


### Bug Fixes

* synchronize PR overview markers and immediate status bar ([#1347](https://github.com/Heey-Global/verity/issues/1347)) ([d70103d](https://github.com/Heey-Global/verity/commit/d70103dfafd03f197a6bfa54af0f166f0371be82))

## [1.59.3](https://github.com/Heey-Global/verity/compare/mobile-v1.59.2...mobile-v1.59.3) (2026-10-08)


### Features

* **projects:** restrict allowed agents per project ([#1326](https://github.com/Heey-Global/verity/issues/1326)) ([e309754](https://github.com/Heey-Global/verity/commit/e30975490d7b637b0bab69299b14ee7a2da039be))

## [1.59.2](https://github.com/Heey-Global/verity/compare/mobile-v1.59.1...mobile-v1.59.2) (2026-10-08)


### Features

* **meetings:** add Attendee online source to Live Meeting ([#1325](https://github.com/Heey-Global/verity/issues/1325)) ([27f66ba](https://github.com/Heey-Global/verity/commit/27f66ba79dbdc9a602cb229c7b10467503769ec4))


### Bug Fixes

* **mobile:** preserve session visibility during drag pickup ([#1328](https://github.com/Heey-Global/verity/issues/1328)) ([dc85aeb](https://github.com/Heey-Global/verity/commit/dc85aeb0385aebb35a0de39a48f1cc0ccec41487))
* **planning:** make plan proposals clear and actionable ([#1324](https://github.com/Heey-Global/verity/issues/1324)) ([fd78ac3](https://github.com/Heey-Global/verity/commit/fd78ac3388e089541c1da1d2d6a31c99d00dd11a))

## [1.59.1](https://github.com/Heey-Global/verity/compare/mobile-v1.59.0...mobile-v1.59.1) (2026-10-08)


### Features

* **mobile:** reorder sessions within projects by long press ([#1323](https://github.com/Heey-Global/verity/issues/1323)) ([98c77f3](https://github.com/Heey-Global/verity/commit/98c77f30a6f92203cf48a5cc506e598309193d9e))
* **sessions:** allow linking sessions in the same project ([#1317](https://github.com/Heey-Global/verity/issues/1317)) ([c366cf3](https://github.com/Heey-Global/verity/commit/c366cf3749b2621a3de769e1761122a310192457))


### Bug Fixes

* **mobile:** move PR status to the session row's second line ([#1321](https://github.com/Heey-Global/verity/issues/1321)) ([a662aa1](https://github.com/Heey-Global/verity/commit/a662aa12575fba2c111951a16151686e92293c38))
* **sandbox:** kill the largest agent command before gVisor's host OOM kill ([#1322](https://github.com/Heey-Global/verity/issues/1322)) ([3be664e](https://github.com/Heey-Global/verity/commit/3be664e9126103d028915f386834ddbf239d0e08))
* **session:** stabilize cancellation, activity and unread indicators ([#1316](https://github.com/Heey-Global/verity/issues/1316)) ([59f357b](https://github.com/Heey-Global/verity/commit/59f357b2e41095590e581e1745118cec6ac78dc7))
* **tasks:** calm capture flow and polish task editing ([#1320](https://github.com/Heey-Global/verity/issues/1320)) ([3056a73](https://github.com/Heey-Global/verity/commit/3056a73c40d70a7901626bf72ee52e15f0beb324))

## [1.58.4](https://github.com/Heey-Global/verity/compare/mobile-v1.58.3...mobile-v1.58.4) (2026-10-07)


### Features

* **mobile:** move session markers to a trailing icon-and-bar column ([#1307](https://github.com/Heey-Global/verity/issues/1307)) ([a4b4c22](https://github.com/Heey-Global/verity/commit/a4b4c22cf3713c76b865912d3645372ca5c5863c))


### Bug Fixes

* **mobile:** stabilize meeting UI and isolate research replies ([#1308](https://github.com/Heey-Global/verity/issues/1308)) ([66ec3d5](https://github.com/Heey-Global/verity/commit/66ec3d567c629c534a8674ae5124809969e1e80d))
* **mobile:** subscribe to PR updates after branch prefetch ([#1305](https://github.com/Heey-Global/verity/issues/1305)) ([9c07247](https://github.com/Heey-Global/verity/commit/9c072477d40dc8fe2f20a61440d0a4ad21e4cc00))
* **session:** require actionable next steps for unfinished outcomes ([#1303](https://github.com/Heey-Global/verity/issues/1303)) ([1caf118](https://github.com/Heey-Global/verity/commit/1caf1184c24395765c3e06b3c8031f065d596b9c))

## [1.58.3](https://github.com/Heey-Global/verity/compare/mobile-v1.58.2...mobile-v1.58.3) (2026-10-07)


### Bug Fixes

* **mobile:** avoid overview renders during settings navigation ([#1299](https://github.com/Heey-Global/verity/issues/1299)) ([c91c8e6](https://github.com/Heey-Global/verity/commit/c91c8e64f04de18b4fc281349b3846a59fdcb0c2))

## [1.58.2](https://github.com/Heey-Global/verity/compare/mobile-v1.58.1...mobile-v1.58.2) (2026-10-07)


### Features

* **mobile:** mark sessions on the row edge and show sharing in green ([#1296](https://github.com/Heey-Global/verity/issues/1296)) ([495135a](https://github.com/Heey-Global/verity/commit/495135a54f409ce1ea8d8d08e207748349a4fc45))
* **tasks:** capture card redesign, shared action menu, agent steps end with their session ([#1292](https://github.com/Heey-Global/verity/issues/1292)) ([bed9367](https://github.com/Heey-Global/verity/commit/bed93677b8d93bf68f12c3d60651394a99ebf995))


### Bug Fixes

* **mobile:** keep session swipe actions opaque and add Edit beside Delete ([#1293](https://github.com/Heey-Global/verity/issues/1293)) ([b7057b6](https://github.com/Heey-Global/verity/commit/b7057b6e7ced977faa8d2cc413c12ec7d7d86e79))
* **web:** match browser sign-in to the preview code page ([#1295](https://github.com/Heey-Global/verity/issues/1295)) ([1e84862](https://github.com/Heey-Global/verity/commit/1e848627bbb218243ab9a4d29b41f187dfe56edb))
* **web:** style the composer input and support drag and drop in the browser ([#1297](https://github.com/Heey-Global/verity/issues/1297)) ([dbc0368](https://github.com/Heey-Global/verity/commit/dbc03680831cec0b5dd95ab2112d324924787920))

## [1.58.1](https://github.com/Heey-Global/verity/compare/mobile-v1.58.0...mobile-v1.58.1) (2026-10-07)


### Bug Fixes

* **mobile:** initialize Unistyles before loading routes ([#1288](https://github.com/Heey-Global/verity/issues/1288)) ([0f89d27](https://github.com/Heey-Global/verity/commit/0f89d27388c3a004aa0ca1c04c0b8e28d6b99a0f))
* **web:** restore layouts and composer behavior and optimize loading ([#1273](https://github.com/Heey-Global/verity/issues/1273)) ([ba34bbb](https://github.com/Heey-Global/verity/commit/ba34bbb6118e5ee92d23ae027dca886c40e94a01))

## [1.57.5](https://github.com/Heey-Global/verity/compare/mobile-v1.57.4...mobile-v1.57.5) (2026-10-07)


### Bug Fixes

* **mobile:** use general diagnostics settings label ([#1285](https://github.com/Heey-Global/verity/issues/1285)) ([915723e](https://github.com/Heey-Global/verity/commit/915723e19fc9311b5667eb6bcf6c83d056a04485))

## [1.57.4](https://github.com/Heey-Global/verity/compare/mobile-v1.57.3...mobile-v1.57.4) (2026-10-07)


### Features

* **mobile:** export update diagnostics from settings ([#1282](https://github.com/Heey-Global/verity/issues/1282)) ([b5046ab](https://github.com/Heey-Global/verity/commit/b5046ab5149546445ecd2294df688c65630f6637))

## [1.57.3](https://github.com/Heey-Global/verity/compare/mobile-v1.57.2...mobile-v1.57.3) (2026-10-07)


### Features

* **mobile:** add session favorites, swipe actions and context menu ([#1275](https://github.com/Heey-Global/verity/issues/1275)) ([4b5c745](https://github.com/Heey-Global/verity/commit/4b5c745650a691bcb8cd0d7f9792d055778ced93))
* **tasks:** quieter task surfaces, agent steps apart, bubble physics ([#1276](https://github.com/Heey-Global/verity/issues/1276)) ([f656a4b](https://github.com/Heey-Global/verity/commit/f656a4bf505c977d3fc30e5dcca6ffadd938018c))

## [1.57.2](https://github.com/Heey-Global/verity/compare/mobile-v1.57.1...mobile-v1.57.2) (2026-10-07)


### Bug Fixes

* **session:** improve knowledge retrieval and concise progress guidance ([#1269](https://github.com/Heey-Global/verity/issues/1269)) ([2e1d901](https://github.com/Heey-Global/verity/commit/2e1d9010663405cdb463c080868ec9074361fd18))

## [1.57.1](https://github.com/Heey-Global/verity/compare/mobile-v1.57.0...mobile-v1.57.1) (2026-10-07)


### Features

* **live:** replace app polling with shared socket updates ([#1262](https://github.com/Heey-Global/verity/issues/1262)) ([bff9df1](https://github.com/Heey-Global/verity/commit/bff9df116a8175ba29edc07b3c2ba0014213c99f))

## [1.56.1](https://github.com/Heey-Global/verity/compare/mobile-v1.56.0...mobile-v1.56.1) (2026-10-06)


### Bug Fixes

* **mobile:** display readable names for all Verity tools ([#1236](https://github.com/Heey-Global/verity/issues/1236)) ([3c59133](https://github.com/Heey-Global/verity/commit/3c591338826d0ba376fab95f5e52ef7c98e6118b))

## [1.54.3](https://github.com/Heey-Global/verity/compare/mobile-v1.54.2...mobile-v1.54.3) (2026-10-06)


### Features

* **tasks:** add durable task persistence and agent access ([#1226](https://github.com/Heey-Global/verity/issues/1226)) ([9f446ec](https://github.com/Heey-Global/verity/commit/9f446ec22f298a086db72803fca1403386075055))


### Bug Fixes

* **mobile:** match static folder breadcrumbs to explorer ([#1220](https://github.com/Heey-Global/verity/issues/1220)) ([31ced91](https://github.com/Heey-Global/verity/commit/31ced918a59f28a13fb54a3e4390943b4d2f79eb))

## [1.54.2](https://github.com/Heey-Global/verity/compare/mobile-v1.54.1...mobile-v1.54.2) (2026-10-06)


### Features

* **broker:** mediate GitHub sandbox traffic through HTTP secret broker ([#1204](https://github.com/Heey-Global/verity/issues/1204)) ([2ff5ca9](https://github.com/Heey-Global/verity/commit/2ff5ca92923fba2f989be248fcd907545c1ed990))
* **mobile:** compact issue and branch refs in header and overview ([#1215](https://github.com/Heey-Global/verity/issues/1215)) ([e50cf97](https://github.com/Heey-Global/verity/commit/e50cf975272444bf7aeb6e958a756baafb8885cc))
* **web:** ship browser client in Core Docker image ([#1216](https://github.com/Heey-Global/verity/issues/1216)) ([63bb411](https://github.com/Heey-Global/verity/commit/63bb411ecedce8c687a7025f43f9c1af57db2d4e))


### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v1.7.0 ([#1194](https://github.com/Heey-Global/verity/issues/1194)) ([7669e6e](https://github.com/Heey-Global/verity/commit/7669e6e896454294b3d136875df25ac06370da76))

## [1.54.1](https://github.com/Heey-Global/verity/compare/mobile-v1.54.0...mobile-v1.54.1) (2026-10-06)


### Bug Fixes

* **mobile:** allow dismissing running server hints ([#1209](https://github.com/Heey-Global/verity/issues/1209)) ([35d3e90](https://github.com/Heey-Global/verity/commit/35d3e907b8d2c8f5ef08c1911c713ba6f79971a9))
* **planning:** avoid redundant tool approval for plan presentation ([#1205](https://github.com/Heey-Global/verity/issues/1205)) ([dd64496](https://github.com/Heey-Global/verity/commit/dd644967a88e63d431339724e27c84d2fd63ea54))

## [1.53.1](https://github.com/Heey-Global/verity/compare/mobile-v1.53.0...mobile-v1.53.1) (2026-10-05)


### Features

* **dev-servers:** manage session servers from Preview and chat ([#1175](https://github.com/Heey-Global/verity/issues/1175)) ([c8aa031](https://github.com/Heey-Global/verity/commit/c8aa03142ec51b3b454119c334a18ecc7bb186ec))
* **session:** add persistent planning with synchronized plan approvals ([#1163](https://github.com/Heey-Global/verity/issues/1163)) ([c774e2b](https://github.com/Heey-Global/verity/commit/c774e2b218b5fd54d65e7b436cf7ffa882a14d11))


### Bug Fixes

* **mobile:** even out preview cards and name running servers by state ([#1167](https://github.com/Heey-Global/verity/issues/1167)) ([310848f](https://github.com/Heey-Global/verity/commit/310848f2e209f57c95c683f5cce93bd79208a9f3))
* **mobile:** keep chat-enabled Google services scoped to the session ([#1171](https://github.com/Heey-Global/verity/issues/1171)) ([7df6fcb](https://github.com/Heey-Global/verity/commit/7df6fcb7676ce21cafcf988e84963e15556a532e))
* **mobile:** pin session row icons to the row's right edge ([#1166](https://github.com/Heey-Global/verity/issues/1166)) ([17c5a0d](https://github.com/Heey-Global/verity/commit/17c5a0d308b97f156c5fc21363c862de96527dd8))

## [1.52.7](https://github.com/Heey-Global/verity/compare/mobile-v1.52.6...mobile-v1.52.7) (2026-10-05)


### Features

* **mobile:** open a session's preview from its list row ([#1154](https://github.com/Heey-Global/verity/issues/1154)) ([c2bb622](https://github.com/Heey-Global/verity/commit/c2bb6222e42074df4d70efddda250aa1c4b319fe))

## [1.52.6](https://github.com/Heey-Global/verity/compare/mobile-v1.52.5...mobile-v1.52.6) (2026-10-05)


### Features

* **remote:** add correlated Core transport diagnostics ([#1150](https://github.com/Heey-Global/verity/issues/1150)) ([809a201](https://github.com/Heey-Global/verity/commit/809a201fe4553fdb8ea8da7183b2e9b844b9b220))

## [1.52.5](https://github.com/Heey-Global/verity/compare/mobile-v1.52.4...mobile-v1.52.5) (2026-10-05)


### ⚠ BREAKING CHANGES

* **sessions:** Session read acknowledgments require counterVersion dev-servers-excluded-v1. Older clients must update before marking sessions seen.

### Bug Fixes

* **deps:** update dependency @agentclientprotocol/sdk to v1.6.0 ([#1137](https://github.com/Heey-Global/verity/issues/1137)) ([0667313](https://github.com/Heey-Global/verity/commit/0667313a9f9260a1b1c714531318e942de3d8773))
* **mobile:** explain both preview tabs in plain words ([#1144](https://github.com/Heey-Global/verity/issues/1144)) ([6b58371](https://github.com/Heey-Global/verity/commit/6b58371534e0571b42f81812d35915f79f45274a))
* **sessions:** exclude dev-server events from unread badges ([#1149](https://github.com/Heey-Global/verity/issues/1149)) ([7bc715b](https://github.com/Heey-Global/verity/commit/7bc715b5cbcebf81b346eac2f7ef7e5c3ded889e))

## [1.52.4](https://github.com/Heey-Global/verity/compare/mobile-v1.52.3...mobile-v1.52.4) (2026-10-04)


### Bug Fixes

* **deps:** update dependency @napi-rs/canvas to v1.0.10 ([#1135](https://github.com/Heey-Global/verity/issues/1135)) ([58a7580](https://github.com/Heey-Global/verity/commit/58a758028357f1a4d05029907bb432425d0d578a))

## [1.52.3](https://github.com/Heey-Global/verity/compare/mobile-v1.52.2...mobile-v1.52.3) (2026-10-04)


### Bug Fixes

* **mobile:** split preview into dev server and static file tabs ([#1128](https://github.com/Heey-Global/verity/issues/1128)) ([2a813a3](https://github.com/Heey-Global/verity/commit/2a813a31aad3734206fe8f645f2d8c5402730e04))

## [1.52.2](https://github.com/Heey-Global/verity/compare/mobile-v1.52.1...mobile-v1.52.2) (2026-10-04)


### Features

* **mobile:** brand Verity tool labels and name Verity CLI runs ([#1125](https://github.com/Heey-Global/verity/issues/1125)) ([856e2d6](https://github.com/Heey-Global/verity/commit/856e2d61e7f537d37f67bdad6ad625014bfea05b))


### Bug Fixes

* **mobile:** include staging prereleases in server changelog ([#1123](https://github.com/Heey-Global/verity/issues/1123)) ([41009e3](https://github.com/Heey-Global/verity/commit/41009e3a2452f5ec660186698ebcd0b99d234a62))
* **mobile:** separate Claude and Codex settings ([#1120](https://github.com/Heey-Global/verity/issues/1120)) ([715744d](https://github.com/Heey-Global/verity/commit/715744d789bc7d4d346fcfb3aacded26d0ecd911))
* **mobile:** show readable names for Verity gateway tools ([#1122](https://github.com/Heey-Global/verity/issues/1122)) ([d790cee](https://github.com/Heey-Global/verity/commit/d790ceee9c0afb562c6b39d02f075f572fcde394))

## [1.52.1](https://github.com/Heey-Global/verity/compare/mobile-v1.52.0...mobile-v1.52.1) (2026-10-04)


### Features

* **automations:** attach recurring automations to sessions ([#1097](https://github.com/Heey-Global/verity/issues/1097)) ([e1dc7eb](https://github.com/Heey-Global/verity/commit/e1dc7eb9b82d5ac39f0e0b1b8e6e9c643b9c0b76))
* **matrix:** expose import failures to Control and room status ([#1112](https://github.com/Heey-Global/verity/issues/1112)) ([90db73c](https://github.com/Heey-Global/verity/commit/90db73cb77b94001b7a52190e1b44a5d6a936ee9))
* **mobile:** version staging OTA releases through Release Please PRs ([#1115](https://github.com/Heey-Global/verity/issues/1115)) ([80a15be](https://github.com/Heey-Global/verity/commit/80a15be8c3637af9efa9873f8774367647da0fcf))
* **preview:** separate target selection from preview access ([#1101](https://github.com/Heey-Global/verity/issues/1101)) ([073384d](https://github.com/Heey-Global/verity/commit/073384d4fcec9933041d37d7c60c93fcdbca453c))


### Bug Fixes

* **automation:** default schedules to the user's time zone ([#1117](https://github.com/Heey-Global/verity/issues/1117)) ([f9a6844](https://github.com/Heey-Global/verity/commit/f9a684430b83f6df2b3181815bbf62f2b0dafc03))
* **mobile:** center session name and branch in header ([#1103](https://github.com/Heey-Global/verity/issues/1103)) ([d2d0767](https://github.com/Heey-Global/verity/commit/d2d0767f686fc753d4b86a696adf6e3ba214c37d))
* **mobile:** open message actions as a menu anchored to the "…" button ([#1110](https://github.com/Heey-Global/verity/issues/1110)) ([dabe408](https://github.com/Heey-Global/verity/commit/dabe4087e7f0a8fed15319036d88d4b75298b11b))
* **mobile:** restore direct Google access shortcuts ([#1106](https://github.com/Heey-Global/verity/issues/1106)) ([c54e521](https://github.com/Heey-Global/verity/commit/c54e5211c71674985012e0acf8de02c1f6c9341c))
* **mobile:** restore the welcome screen with a subtle demo link ([#1096](https://github.com/Heey-Global/verity/issues/1096)) ([c692e6e](https://github.com/Heey-Global/verity/commit/c692e6e420517ff18689215d48fe468715900ea1))
* **mobile:** show a clean empty state for an unconnected Drive tab ([#1113](https://github.com/Heey-Global/verity/issues/1113)) ([2cdfafb](https://github.com/Heey-Global/verity/commit/2cdfafbf19fedd651aa5b4ac1dabfff0fad7e44b))
* **mobile:** show GitHub's pending merge test instead of a dead merge button ([#1105](https://github.com/Heey-Global/verity/issues/1105)) ([94600b1](https://github.com/Heey-Global/verity/commit/94600b1c8a15a35dff395fad8c92558a438dc09d))
* **mobile:** simplify empty session starter cards ([#1108](https://github.com/Heey-Global/verity/issues/1108)) ([9e8c7a2](https://github.com/Heey-Global/verity/commit/9e8c7a27c990b8e0324d09a20636489d68c74aa9))
* **mobile:** simplify Matrix settings and expose connector errors ([#1102](https://github.com/Heey-Global/verity/issues/1102)) ([713ecb4](https://github.com/Heey-Global/verity/commit/713ecb41b3be9966171940fc32f65b8a69e0c4c9))
* preserve read sessions across restarts and separate update channel settings ([#1111](https://github.com/Heey-Global/verity/issues/1111)) ([1a688a4](https://github.com/Heey-Global/verity/commit/1a688a495520f110e4c841b477bd6c8b55220f37))
* **preview:** allow local connector transport and clarify opening actions ([#1090](https://github.com/Heey-Global/verity/issues/1090)) ([a59dc7d](https://github.com/Heey-Global/verity/commit/a59dc7db4e420f479c5278ca548e0963eeb452e0))
* **session:** recognize model-specific usage limit refusals ([#1099](https://github.com/Heey-Global/verity/issues/1099)) ([e3068db](https://github.com/Heey-Global/verity/commit/e3068dbee38b23be5c218e0b61c74b0163e58da4))

## Staging OTA changelog

Release Please records each version published to Staging here. Production promotes the same version.
