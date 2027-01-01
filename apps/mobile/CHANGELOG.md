# Changelog

## [1.104.0](https://github.com/Heey-Global/verity/compare/mobile-v1.103.0...mobile-v1.104.0) (2027-01-01)


### Features

* **backup:** keep encrypted remote copies in Verity Backup ([#3760](https://github.com/Heey-Global/verity/issues/3760)) ([77c952e](https://github.com/Heey-Global/verity/commit/77c952eca7a334dcb25764304c8f25a0b336146e))
* **backup:** seal the recovery key between app and server ([#3757](https://github.com/Heey-Global/verity/issues/3757)) ([ce9f520](https://github.com/Heey-Global/verity/commit/ce9f52021eedfdde1f3c88bff509d887785dfe39))
* **backup:** show compact capture progress and incomplete projects in settings ([#3743](https://github.com/Heey-Global/verity/issues/3743)) ([e22e168](https://github.com/Heey-Global/verity/commit/e22e1681da442f2b3e0cac408e4f333855cd778d))
* **backup:** start a one-time backup and show retry and storage status ([#3727](https://github.com/Heey-Global/verity/issues/3727)) ([16eeca9](https://github.com/Heey-Global/verity/commit/16eeca9b19b4db5d119fb29fad56cffb51fe1c9c))
* dev-server start cards answer Deny, Allow once and Allow for this session ([#3678](https://github.com/Heey-Global/verity/issues/3678)) ([51587ef](https://github.com/Heey-Global/verity/commit/51587ef55a741d68b4f921ee39f37fdb2d32f39d))
* keep mockups in the plan and start the code from their review ([#3650](https://github.com/Heey-Global/verity/issues/3650)) ([f03c177](https://github.com/Heey-Global/verity/commit/f03c17757581682e5069481241b7308baf8746ca))
* **mobile:** unfold the session progress bar to each step's details ([#3675](https://github.com/Heey-Global/verity/issues/3675)) ([052a292](https://github.com/Heey-Global/verity/commit/052a2929e4231015e07a58b7b66c548308c01fd2))
* **models:** add Claude Opus 5.6 and Claude Sonnet 5.6 ([#3690](https://github.com/Heey-Global/verity/issues/3690)) ([9d5856e](https://github.com/Heey-Global/verity/commit/9d5856e279353657d97b61bc819dfffb39ebfb11))
* one access decision bar for secrets, Docker and network requests ([#3658](https://github.com/Heey-Global/verity/issues/3658)) ([a75a93a](https://github.com/Heey-Global/verity/commit/a75a93a8edf9b333f1c058b76eeb1214348e7bc1))
* **review:** show a missing review before merging ([#3659](https://github.com/Heey-Global/verity/issues/3659)) ([26250bf](https://github.com/Heey-Global/verity/commit/26250bff68255fc2be0fecd8633709ba762225c9))
* **sandbox:** show update progress and protect running replacements ([#3649](https://github.com/Heey-Global/verity/issues/3649)) ([d0bae69](https://github.com/Heey-Global/verity/commit/d0bae69ab81760460a9647752c6c963b5322c729))
* **sandbox:** show what holds a sandbox update and continue by itself ([#3790](https://github.com/Heey-Global/verity/issues/3790)) ([5235053](https://github.com/Heey-Global/verity/commit/523505336bb87ffcbca2e3de609788fca7e1adc6))
* **server:** require approval for local network access from sandboxes ([d1553d7](https://github.com/Heey-Global/verity/commit/d1553d7edc074d9004c64456a865e2d634ff4a47))
* **storage:** remove finished checkouts without a session ([#3788](https://github.com/Heey-Global/verity/issues/3788)) ([62eeded](https://github.com/Heey-Global/verity/commit/62eededcc8151d960f1ebdbb085e58fc5e095168))


### Bug Fixes

* **assistant:** show handoff destination and delivery status ([#3653](https://github.com/Heey-Global/verity/issues/3653)) ([a08adaf](https://github.com/Heey-Global/verity/commit/a08adafabed2abe7a0e4e18866e7f39d4a5a1358))
* **backup:** isolate Git verification failures in compact backups ([#3783](https://github.com/Heey-Global/verity/issues/3783)) ([083186c](https://github.com/Heey-Global/verity/commit/083186c69f4950d2cc588c14fed60861274622f2))
* **backup:** report why scheduled and pre-update captures fail ([#3712](https://github.com/Heey-Global/verity/issues/3712)) ([054b2f5](https://github.com/Heey-Global/verity/commit/054b2f5aa7df7f39d862262538b4a7131e7e4866))
* call the project container a sandbox in user-facing text ([#3703](https://github.com/Heey-Global/verity/issues/3703)) ([37997a6](https://github.com/Heey-Global/verity/commit/37997a64e526cfaee01b2915788a00e8482050b1))
* **control:** use session model selection and provider accounts ([#3655](https://github.com/Heey-Global/verity/issues/3655)) ([08ead15](https://github.com/Heey-Global/verity/commit/08ead15de24e491c9dd916caf3e32cb4341fa87b))
* **egress:** keep approved destinations open through rule changes and DNS failures ([#3838](https://github.com/Heey-Global/verity/issues/3838)) ([a5b0daf](https://github.com/Heey-Global/verity/commit/a5b0dafb86ad3ea9760ea28ed1d022c7a999078f))
* **egress:** keep the host service alive on a refused start and verify it on updates ([#3787](https://github.com/Heey-Global/verity/issues/3787)) ([d9d5951](https://github.com/Heey-Global/verity/commit/d9d595184f8e300d6269de49460428e794d50088))
* **meetings:** keep long live meetings transcribed, saved and analyzed ([#3831](https://github.com/Heey-Global/verity/issues/3831)) ([254cc10](https://github.com/Heey-Global/verity/commit/254cc10ce135f76027fdf4f1f1f0d9454e824bf6))
* **mobile:** answer the next approval card while the previous one is still being sent ([#3833](https://github.com/Heey-Global/verity/issues/3833)) ([7b9eec7](https://github.com/Heey-Global/verity/commit/7b9eec7d10f4b75f917c4db2d8f189aaf64ab31a))
* **mobile:** center the merge button in the pull request strip ([#3687](https://github.com/Heey-Global/verity/issues/3687)) ([30edecb](https://github.com/Heey-Global/verity/commit/30edecb97641c23ea8c912f301d15bdc0e072a16))
* **mobile:** clarify pull request progress colors ([#3660](https://github.com/Heey-Global/verity/issues/3660)) ([5865820](https://github.com/Heey-Global/verity/commit/5865820de039718093154c442a49e3d2eda2346c))
* **mobile:** dismiss the local network notice per server ([#3764](https://github.com/Heey-Global/verity/issues/3764)) ([1f4b699](https://github.com/Heey-Global/verity/commit/1f4b699a95703d36db3d18e6e8322c7a0ed12e52))
* **mobile:** hide secondary plan actions when collapsed ([#3673](https://github.com/Heey-Global/verity/issues/3673)) ([268964d](https://github.com/Heey-Global/verity/commit/268964d43e0e4535bef31c8ee3e09cad1aadb83f))
* **mobile:** keep Rebuild available after a failed health request ([#3815](https://github.com/Heey-Global/verity/issues/3815)) ([305c7eb](https://github.com/Heey-Global/verity/commit/305c7eb45a9117933962618250a514d1c6aad5b5))
* **mobile:** name the shared secrets on a folded card and show its approval id ([#3702](https://github.com/Heey-Global/verity/issues/3702)) ([f1c0ac1](https://github.com/Heey-Global/verity/commit/f1c0ac1671b7677fa8c0b00e736daaffadf89fba))
* **mobile:** resolve SVG selectors with patched domutils ([#3679](https://github.com/Heey-Global/verity/issues/3679)) ([a83699d](https://github.com/Heey-Global/verity/commit/a83699d0203b6f35166cfe02664434d45e55bd54))
* **mobile:** show a loading state and prioritize the mockup screen in view ([#3677](https://github.com/Heey-Global/verity/issues/3677)) ([ada0dfc](https://github.com/Heey-Global/verity/commit/ada0dfc463a76dea26884683ae23b117a867d6d4))
* **mobile:** treat a merge without an answer from Core as unconfirmed ([#3674](https://github.com/Heey-Global/verity/issues/3674)) ([bbeb670](https://github.com/Heey-Global/verity/commit/bbeb6706526f1bedd58c8d06919fb8581d1870fc))
* **planning:** show one plan card and keep the composer on screen ([#3810](https://github.com/Heey-Global/verity/issues/3810)) ([594e37c](https://github.com/Heey-Global/verity/commit/594e37c18f534703f112fb77a439a6a8912ac075))
* **sandbox:** recover protected cold wakes after direct refresh failures ([#3768](https://github.com/Heey-Global/verity/issues/3768)) ([8fba89f](https://github.com/Heey-Global/verity/commit/8fba89fcaf29018a799ff1bec2fedab5c446b7e7))
* **server:** apply built sandbox images instead of re-queuing and deferring them ([#3631](https://github.com/Heey-Global/verity/issues/3631)) ([52fdf6c](https://github.com/Heey-Global/verity/commit/52fdf6c1d96f0e98bcffc77f99627567f4403c3c))
* **server:** load the local network block next to newer firewall tables ([#3770](https://github.com/Heey-Global/verity/issues/3770)) ([1031c36](https://github.com/Heey-Global/verity/commit/1031c36666d1925a2b4c3654f78af89cd8e63b0a))
* **session:** keep the progress bar on the branch in progress and recover Merge quickly ([#3776](https://github.com/Heey-Global/verity/issues/3776)) ([4065f19](https://github.com/Heey-Global/verity/commit/4065f19ac86a4a9613569e3c5ab6a7ec13b94498))
* **session:** show CI running beside a review and fade results of a replaced head ([#3789](https://github.com/Heey-Global/verity/issues/3789)) ([690ac35](https://github.com/Heey-Global/verity/commit/690ac35049dcecdbff44814749fb7e496feb8b69))
* **session:** show the next pull request of a reused branch in the progress bar ([#3825](https://github.com/Heey-Global/verity/issues/3825)) ([12ddcd8](https://github.com/Heey-Global/verity/commit/12ddcd842253727c3cad222d3d1d225e003c1bf7))
* **vulnerabilities:** open findings from Home and rescan after a merge ([#3824](https://github.com/Heey-Global/verity/issues/3824)) ([e52cb55](https://github.com/Heey-Global/verity/commit/e52cb5575090d5631ad5d361832e0aad270ccdca))

## [1.103.0](https://github.com/Heey-Global/verity/compare/mobile-v1.102.0...mobile-v1.103.0) (2026-12-21)


### Features

* **devices:** recognise a re-paired installation and lapse unused pairings ([#3543](https://github.com/Heey-Global/verity/issues/3543)) ([c6b359c](https://github.com/Heey-Global/verity/commit/c6b359c4debae60bd7bb19aae2fa8e1da0f2942c))
* **knowledge:** protect Wiki records, resolve conflicts in the app and keep maintenance running ([#3557](https://github.com/Heey-Global/verity/issues/3557)) ([642310a](https://github.com/Heey-Global/verity/commit/642310aed753b8e5f6bd177d6f3b4e4f787615f9))
* **knowledge:** search project knowledge and cite sources in agents, the assistant and live meetings ([#3558](https://github.com/Heey-Global/verity/issues/3558)) ([d9816c1](https://github.com/Heey-Global/verity/commit/d9816c152386f960c89e5cf44033bff37eeeebcd))
* **mobile:** one readable approval card for every request ([#3507](https://github.com/Heey-Global/verity/issues/3507)) ([06cf700](https://github.com/Heey-Global/verity/commit/06cf700b227c24dade512768719e13c3994f36e5))
* **mobile:** show session progress in one bar above the composer ([#3598](https://github.com/Heey-Global/verity/issues/3598)) ([9ff31af](https://github.com/Heey-Global/verity/commit/9ff31afc3e011c6e02521bd6a5fe8a97c5ae9682))
* **mobile:** show the server code review and decide it with Face ID ([#3616](https://github.com/Heey-Global/verity/issues/3616)) ([a170b2c](https://github.com/Heey-Global/verity/commit/a170b2c870b80161fea4eb5bbc68ed60eaa39999))
* **network:** approve sandbox destinations and resume sessions ([#3497](https://github.com/Heey-Global/verity/issues/3497)) ([41d043e](https://github.com/Heey-Global/verity/commit/41d043ed488885e53e55301106bdf1920f7ed7f1))
* **sessions:** inherit linked models and make plans easier to read and copy ([#3517](https://github.com/Heey-Global/verity/issues/3517)) ([30a1771](https://github.com/Heey-Global/verity/commit/30a1771fb7715025221c50e0b8c74428dd31f55b))


### Bug Fixes

* **assistant:** keep handoff approvals in the Verity panel ([#3597](https://github.com/Heey-Global/verity/issues/3597)) ([fffe3d3](https://github.com/Heey-Global/verity/commit/fffe3d35e680990d40182789d2f5aa22975bcede))
* **auth:** keep valid device tokens and stop duplicate device entries ([#3542](https://github.com/Heey-Global/verity/issues/3542)) ([0d4a5f3](https://github.com/Heey-Global/verity/commit/0d4a5f37d727275658f46f62d478f3e2d7d99939))
* **deps:** update dependency @modelcontextprotocol/ext-apps to v2.1.0 ([#3530](https://github.com/Heey-Global/verity/issues/3530)) ([f79785f](https://github.com/Heey-Global/verity/commit/f79785faf94dbc13b9311436a0d3f2bb7fb8725c))
* **deps:** update dependency @modelcontextprotocol/ext-apps to v2.2.0 ([#3593](https://github.com/Heey-Global/verity/issues/3593)) ([f80bf52](https://github.com/Heey-Global/verity/commit/f80bf5244445845f86aa547496dca114e29f22d3))
* **knowledge:** transcribe chat images on managed installs, keep binaries out of the Wiki and retire the database library routes ([#3560](https://github.com/Heey-Global/verity/issues/3560)) ([e5bb319](https://github.com/Heey-Global/verity/commit/e5bb3192d42c4e429526a479d4b91dea62d250eb))
* **meetings:** report a refused knowledge binding and keep waiting for an unsynced meeting ([#3559](https://github.com/Heey-Global/verity/issues/3559)) ([79fcc9d](https://github.com/Heey-Global/verity/commit/79fcc9d12f2c3b2779bc791aee0e527cfa2afd45))
* **mobile:** clarify credential access and unify approval cards ([#3518](https://github.com/Heey-Global/verity/issues/3518)) ([ff6b647](https://github.com/Heey-Global/verity/commit/ff6b647c0bee884272e374db465f2d8fc8593d04))
* **mobile:** give session coordination details the full card width ([#3533](https://github.com/Heey-Global/verity/issues/3533)) ([053a6f1](https://github.com/Heey-Global/verity/commit/053a6f129b22df9363b7876b185c9e8ea66bbebe))
* **mobile:** keep approval titles readable and actions visible ([#3524](https://github.com/Heey-Global/verity/issues/3524)) ([d482f3d](https://github.com/Heey-Global/verity/commit/d482f3d3030a1d32e3501bbb010f07733c744420))
* **mobile:** keep the ExitPlanMode warning when its input is not summarised ([#3511](https://github.com/Heey-Global/verity/issues/3511)) ([2e32a12](https://github.com/Heey-Global/verity/commit/2e32a126f417bb7b3eda10c26eed7d36df9710dd))
* **mobile:** leave server updates to the connection bar in sessions ([#3572](https://github.com/Heey-Global/verity/issues/3572)) ([bebfdb2](https://github.com/Heey-Global/verity/commit/bebfdb20298095d87f523dd61315bb0910a054f5))
* **mobile:** move plan tools below the plan content ([#3573](https://github.com/Heey-Global/verity/issues/3573)) ([d1c31b6](https://github.com/Heey-Global/verity/commit/d1c31b6390f004a54530a98e0b30d59debcb524e))
* **mobile:** say that "Allow for now" covers the whole project ([#3513](https://github.com/Heey-Global/verity/issues/3513)) ([e7912d9](https://github.com/Heey-Global/verity/commit/e7912d9720a5d441d23a632752da4cbc08d1d38c))
* **mobile:** show retryable pull request merge errors ([#3615](https://github.com/Heey-Global/verity/issues/3615)) ([ee2ebc1](https://github.com/Heey-Global/verity/commit/ee2ebc1601f3b813f699c1671861c5a49b2cf753))
* **planning:** unblock approved implementations and move answered plans into chat ([#3567](https://github.com/Heey-Global/verity/issues/3567)) ([a62b2e2](https://github.com/Heey-Global/verity/commit/a62b2e2ab3f6cce4a103c68b34153bad75d26493))
* **projects:** delete projects for good, with their knowledge and data ([#3569](https://github.com/Heey-Global/verity/issues/3569)) ([72f7cfa](https://github.com/Heey-Global/verity/commit/72f7cfaf249d778c8ab98a3ed1a8eb42784e379b))
* **server:** read the review clone as its owner and let a person pass a failed review ([#3624](https://github.com/Heey-Global/verity/issues/3624)) ([056d9a4](https://github.com/Heey-Global/verity/commit/056d9a4055b9deba3532d7469fac65fbe1c98972))
* **storage:** admit builds and dependency installs for measured growth ([#3499](https://github.com/Heey-Global/verity/issues/3499)) ([2e90a9d](https://github.com/Heey-Global/verity/commit/2e90a9d8567566f87d2eb2bbe1d4f602797d9f9e))
* **storage:** reclaim under low disk and name the cause of refused rebuilds ([#3512](https://github.com/Heey-Global/verity/issues/3512)) ([aca47a5](https://github.com/Heey-Global/verity/commit/aca47a58adebe1eac1ca20962be03dd21709f83e))

## [1.102.0](https://github.com/Heey-Global/verity/compare/mobile-v1.101.0...mobile-v1.102.0) (2026-12-14)


### Features

* **mobile:** approve protected secrets with Face ID ([#3459](https://github.com/Heey-Global/verity/issues/3459)) ([a81921e](https://github.com/Heey-Global/verity/commit/a81921e70922cfe511f7e8202ed1e6d3d7021c25))
* **mobile:** catch tokens pasted into a meeting's notes and questions ([#3474](https://github.com/Heey-Global/verity/issues/3474)) ([3e2e8b0](https://github.com/Heey-Global/verity/commit/3e2e8b045979fd746e5d4a1304ef35ee92cc0586))
* **mobile:** catch tokens pasted into the chat before the agent sees them ([#3472](https://github.com/Heey-Global/verity/issues/3472)) ([fb9a411](https://github.com/Heey-Global/verity/commit/fb9a4111fa219471616327d46c7d0fffd9456681))
* **mobile:** stop and resume a project's secrets from the app ([#3470](https://github.com/Heey-Global/verity/issues/3470)) ([797af9c](https://github.com/Heey-Global/verity/commit/797af9c5d2a09628b6eacc7116ff36202bf116b2))
* **opencode:** choose models per provider in one unified OpenCode flow ([#3461](https://github.com/Heey-Global/verity/issues/3461)) ([1c7ab79](https://github.com/Heey-Global/verity/commit/1c7ab794bc7ac216c63861bae8822560f5c88a8c))
* **safe:** set up a trap secret per project and trip it on the attempt ([#3471](https://github.com/Heey-Global/verity/issues/3471)) ([5db8fd5](https://github.com/Heey-Global/verity/commit/5db8fd51c0f77f2f0c897f8a450cfc7a331d2850))
* switch on secret protection and replace protected values with Face ID ([#3462](https://github.com/Heey-Global/verity/issues/3462)) ([b39dcd8](https://github.com/Heey-Global/verity/commit/b39dcd84b35f47856af33ed3613df4f20512c28d))


### Bug Fixes

* **chat:** open file links directly ([#3489](https://github.com/Heey-Global/verity/issues/3489)) ([63b044b](https://github.com/Heey-Global/verity/commit/63b044ba9d2d14e1aff9575d46f0968f2edc57dd))
* **deps:** update dependency @expo-google-fonts/inter to v0.4.3 ([#3465](https://github.com/Heey-Global/verity/issues/3465)) ([6b9b66f](https://github.com/Heey-Global/verity/commit/6b9b66f5d0182599160c2421a83782b4025d2590))
* **mobile:** render links in bold Markdown text ([#3485](https://github.com/Heey-Global/verity/issues/3485)) ([82cf27d](https://github.com/Heey-Global/verity/commit/82cf27d5e1b88ae74cb98e59072e2e9496d922b4))
* **mobile:** show sandbox rebuilds in project views ([#3496](https://github.com/Heey-Global/verity/issues/3496)) ([3959d6a](https://github.com/Heey-Global/verity/commit/3959d6ad216e92ad6d1ec477958b4c9a682ee7ae))
* **mobile:** start project sessions in the split pane on wide screens ([#3487](https://github.com/Heey-Global/verity/issues/3487)) ([7ad617b](https://github.com/Heey-Global/verity/commit/7ad617bd69ef4ab4c26cb6b51261d0b4722b7bac))
* **mobile:** synchronize pull request merge status ([#3490](https://github.com/Heey-Global/verity/issues/3490)) ([46bc6b0](https://github.com/Heey-Global/verity/commit/46bc6b0bc13f0bc2ff52971a04780e3f3ea56a6f))

## [1.101.0](https://github.com/Heey-Global/verity/compare/mobile-v1.100.0...mobile-v1.101.0) (2026-12-12)


### Features

* **mobile:** add hardware-backed Secret Safe approval signing ([#3428](https://github.com/Heey-Global/verity/issues/3428)) ([85221cd](https://github.com/Heey-Global/verity/commit/85221cd35789fc6551c375d58b55b4ee9b85cf30))
* **mobile:** add the verity_docker approval card and a session allowance for reads ([#3347](https://github.com/Heey-Global/verity/issues/3347)) ([0d81370](https://github.com/Heey-Global/verity/commit/0d81370e95449a7186e8c249636c3cf324d978be))
* **mobile:** manage Secret Safe approval devices in settings ([#3449](https://github.com/Heey-Global/verity/issues/3449)) ([692ed60](https://github.com/Heey-Global/verity/commit/692ed60c302637b60a1962f94aca6eaa8a2ff27b))
* **mobile:** manage secrets stored in Verity with on-device encryption ([#3326](https://github.com/Heey-Global/verity/issues/3326)) ([dfe82b5](https://github.com/Heey-Global/verity/commit/dfe82b53f738583095f7215d745f5cddc7aeb5cf))
* **mobile:** set up and add Secret Safe approval devices ([#3433](https://github.com/Heey-Global/verity/issues/3433)) ([927ef0d](https://github.com/Heey-Global/verity/commit/927ef0df64782e31b181dc8cbc42f1b844589906))
* **mobile:** show how secrets reach a program and confirm plaintext explicitly ([#3391](https://github.com/Heey-Global/verity/issues/3391)) ([ef96164](https://github.com/Heey-Global/verity/commit/ef96164ddfcaa3842fcea9492dcb99709019ec7f))
* **opencode:** support personal and shared providers with turn authorization ([#3451](https://github.com/Heey-Global/verity/issues/3451)) ([df626e9](https://github.com/Heey-Global/verity/commit/df626e95649483b0f8ed20eaa0b258e4ef394c14))
* **secret-contracts:** add devices by comparing six digits (ADR 0038) ([#3431](https://github.com/Heey-Global/verity/issues/3431)) ([50a43b4](https://github.com/Heey-Global/verity/commit/50a43b423d2188c7116cadfa155289b839e018e9))
* **secret-contracts:** describe device-signed approvals (ADR 0038) ([#3399](https://github.com/Heey-Global/verity/issues/3399)) ([ddd73f4](https://github.com/Heey-Global/verity/commit/ddd73f4218abb1ce481d07968ecd12330202bb1e))
* **secrets:** destinations for project secrets, enforced for brokered HTTP (ADR 0036) ([#3357](https://github.com/Heey-Global/verity/issues/3357)) ([5fec15c](https://github.com/Heey-Global/verity/commit/5fec15ce958b11ca483964d1fba1c274e1920c83))
* **security:** sign preview connector images and expose update digests ([#3334](https://github.com/Heey-Global/verity/issues/3334)) ([514a4f6](https://github.com/Heey-Global/verity/commit/514a4f68158a41c3731abec25396d64c7ba7bb19))
* **server:** expose Safe approval devices and security alerts ([#3427](https://github.com/Heey-Global/verity/issues/3427)) ([a7f33a3](https://github.com/Heey-Global/verity/commit/a7f33a355e38ebc08eeffef7fbe917340cb5caef))
* **server:** follow a GitHub repository that was deleted and recreated under the same name ([#3419](https://github.com/Heey-Global/verity/issues/3419)) ([49ab081](https://github.com/Heey-Global/verity/commit/49ab081df092a7bf051bc7178b4314dcba09e98a))
* **vault:** escrow the Safe master key for the backup recovery key ([#3329](https://github.com/Heey-Global/verity/issues/3329)) ([e017d1a](https://github.com/Heey-Global/verity/commit/e017d1abd11d51d28ebcbad2c9de7ec348708f3b))
* **vault:** hybrid post-quantum key establishment for backups and Safe imports ([#3378](https://github.com/Heey-Global/verity/issues/3378)) ([2ea494a](https://github.com/Heey-Global/verity/commit/2ea494ab7f4d60c7fc3cf7c2213462eb3bcbde08))


### Bug Fixes

* **egress:** re-assess the host automatically after native package drift ([#3386](https://github.com/Heey-Global/verity/issues/3386)) ([5f8b870](https://github.com/Heey-Global/verity/commit/5f8b8700fe9ac33b4a5517bd0b6d87fa41911469))
* **mobile:** avoid calling animated refs on the UI runtime ([#3328](https://github.com/Heey-Global/verity/issues/3328)) ([1b9f23f](https://github.com/Heey-Global/verity/commit/1b9f23f27755086fe581e899711399c5ec32b750))
* **vault:** require protection support for built-in delivery ([#3424](https://github.com/Heey-Global/verity/issues/3424)) ([b716885](https://github.com/Heey-Global/verity/commit/b716885aad52ba9cb2aacd3ddcb9d600d5f33d5e))

## [1.100.0](https://github.com/Heey-Global/verity/compare/mobile-v1.99.0...mobile-v1.100.0) (2026-12-06)


### Features

* **accounts:** manage several and managed AI accounts in the app ([#3263](https://github.com/Heey-Global/verity/issues/3263)) ([64e3fe4](https://github.com/Heey-Global/verity/commit/64e3fe46ae25c73900a21542c73d215b2d8ce7e2))
* **accounts:** share one OpenCode provider key with selected members ([#3298](https://github.com/Heey-Global/verity/issues/3298)) ([f5f4945](https://github.com/Heey-Global/verity/commit/f5f49450d45ce5c83514ce62c7f615e6c3e40e2a))
* **accounts:** show when an AI account's sign-in expired ([#3282](https://github.com/Heey-Global/verity/issues/3282)) ([7c74e77](https://github.com/Heey-Global/verity/commit/7c74e77229653d1043b03d350ea46d67803105ac))
* **accounts:** tell unnamed AI accounts apart and return a session to the default ([#3276](https://github.com/Heey-Global/verity/issues/3276)) ([d2266f3](https://github.com/Heey-Global/verity/commit/d2266f310dc3a121d90c78e4f769869748020b63))
* keep favorites and overview order per person ([#3220](https://github.com/Heey-Global/verity/issues/3220)) ([204e3ab](https://github.com/Heey-Global/verity/commit/204e3ab84b53f802f9e857e62b3106d5762b7cde))
* **network-shares:** stream workspace transfers and verified recursive deletion ([#3224](https://github.com/Heey-Global/verity/issues/3224)) ([b079ba7](https://github.com/Heey-Global/verity/commit/b079ba79244c453cc84c708d4cd14bb735e0a030))
* offer project screens by the viewer's project rights ([#3228](https://github.com/Heey-Global/verity/issues/3228)) ([b938a58](https://github.com/Heey-Global/verity/commit/b938a5861da8276c6e2a7b89814f676d41370f4a))
* **qa:** start a fix session from "Where time is lost" ([#3231](https://github.com/Heey-Global/verity/issues/3231)) ([d3aa8a1](https://github.com/Heey-Global/verity/commit/d3aa8a199aace494cc96964a11e51cd0e7de7f16))
* **self-update:** back up before a PostgreSQL major upgrade and compare row content ([#3304](https://github.com/Heey-Global/verity/issues/3304)) ([c3bad8b](https://github.com/Heey-Global/verity/commit/c3bad8b9a08d371de8d8d85d9cd408f673724fcf))
* **self-update:** show the database and guide PostgreSQL major upgrades in the app ([#3297](https://github.com/Heey-Global/verity/issues/3297)) ([c83b383](https://github.com/Heey-Global/verity/commit/c83b383413cf3f4874cf94df090403a80bb8fafe))
* **server:** let agents use secrets stored in Verity ([#3306](https://github.com/Heey-Global/verity/issues/3306)) ([0b1bfd0](https://github.com/Heey-Global/verity/commit/0b1bfd07aa75d2c868075098b247428a90606890))
* **sessions:** let a session's issue link end, change or be removed ([#3241](https://github.com/Heey-Global/verity/issues/3241)) ([cc083cc](https://github.com/Heey-Global/verity/commit/cc083cc88a4801242a8b84037c5d20119e9021b9))


### Bug Fixes

* **accounts:** keep a person's chosen AI account across switches ([#3268](https://github.com/Heey-Global/verity/issues/3268)) ([05a861d](https://github.com/Heey-Global/verity/commit/05a861dd5593dcc4ee5e75427e96b3042dde390d))
* **auth:** show the Claude sign-in link again and reap stalled login processes ([#3247](https://github.com/Heey-Global/verity/issues/3247)) ([0de1730](https://github.com/Heey-Global/verity/commit/0de1730e85caed0c649296148baad4c72e19ea39))
* **mcp-apps:** run app actions without approval and keep the card result ([#3223](https://github.com/Heey-Global/verity/issues/3223)) ([041232a](https://github.com/Heey-Global/verity/commit/041232a316692cea39cb6623fc79584588fdc01e))
* **mobile:** draw every section heading in the grey label style ([#3243](https://github.com/Heey-Global/verity/issues/3243)) ([c1a18ff](https://github.com/Heey-Global/verity/commit/c1a18ff9b4d0cd30f9a695fb9b06d21944ce3baf))
* **mobile:** order the Updates screen app, server, database ([#3316](https://github.com/Heey-Global/verity/issues/3316)) ([40a4c19](https://github.com/Heey-Global/verity/commit/40a4c1952369f2518cf002950dcd5366a3fc2e7c))
* **mobile:** reduce overview renders during live catch-up ([#3244](https://github.com/Heey-Global/verity/issues/3244)) ([ec297d7](https://github.com/Heey-Global/verity/commit/ec297d76f904d5d3e9c55aa8dd1afe255aa59e18))
* **mobile:** restore settings row dividers ([#3283](https://github.com/Heey-Global/verity/issues/3283)) ([598e367](https://github.com/Heey-Global/verity/commit/598e36743bde32fb11d0f74aacb423362d54ea97))
* **qa:** let the server's answer replace a just-started fix, and drop dropped tasks ([#3237](https://github.com/Heey-Global/verity/issues/3237)) ([c7cd07a](https://github.com/Heey-Global/verity/commit/c7cd07a858e65cb359f848e1a8688dd5376d1db6))

## [1.99.0](https://github.com/Heey-Global/verity/compare/mobile-v1.98.0...mobile-v1.99.0) (2026-12-03)


### Features

* **assistant:** send photos and files from Verity's panel ([#3217](https://github.com/Heey-Global/verity/issues/3217)) ([c2f2637](https://github.com/Heey-Global/verity/commit/c2f2637988f0c5e04fd50cfbede4b7008d4f9a6c))
* **mobile:** offer Home and project page actions by the viewer's project rights ([#3219](https://github.com/Heey-Global/verity/issues/3219)) ([a404e8a](https://github.com/Heey-Global/verity/commit/a404e8abf697ed4e6e92e8c1a6d7fec95e2cedd5))
* **mobile:** offer session actions by the viewer's project rights ([#3210](https://github.com/Heey-Global/verity/issues/3210)) ([8e9373d](https://github.com/Heey-Global/verity/commit/8e9373d6c06340b220d006078d46a7574d609b9e))
* open push, previews, meeting upload, QA cards and search to members ([#3200](https://github.com/Heey-Global/verity/issues/3200)) ([d682b0f](https://github.com/Heey-Global/verity/commit/d682b0f6fb17517a1e1ac765841fc4288f5d8501))
* **qa:** history of worked cases, last release on quiet weeks, no empty time-lost section ([#3216](https://github.com/Heey-Global/verity/issues/3216)) ([d7e8ef0](https://github.com/Heey-Global/verity/commit/d7e8ef0ebe75e4c7ecb50cd2fd4d482027dc7b63))
* **qa:** list cases in progress and their history instead of QA's steps ([#3175](https://github.com/Heey-Global/verity/issues/3175)) ([47e4bde](https://github.com/Heey-Global/verity/commit/47e4bde8d8e203543ccf09f3652bd56ade69b572))
* **qa:** name where CI time is lost, with a task for each ([#3187](https://github.com/Heey-Global/verity/issues/3187)) ([d0ba572](https://github.com/Heey-Global/verity/commit/d0ba5727604c86434b5f902ce92bcddf64833f43))
* **qa:** rebuild the case page and add Repair now ([#3214](https://github.com/Heey-Global/verity/issues/3214)) ([b355aec](https://github.com/Heey-Global/verity/commit/b355aec166819a3cc6c856c4aaae35551c4c4eb1))
* **qa:** repair each case in one session named after it ([#3173](https://github.com/Heey-Global/verity/issues/3173)) ([11c42cb](https://github.com/Heey-Global/verity/commit/11c42cb9accc112fd5e897b9a2dbafd69d8732dc))
* **qa:** show each case's real stage and why nobody repairs it ([#3208](https://github.com/Heey-Global/verity/issues/3208)) ([d01ea1a](https://github.com/Heey-Global/verity/commit/d01ea1a7be235b7716de147cd9260d7d12cf33a9))
* **qa:** show the weekly numbers on the QA page ([#3183](https://github.com/Heey-Global/verity/issues/3183)) ([3e7596d](https://github.com/Heey-Global/verity/commit/3e7596d695bfdb9de64c665651ceb78ff972c2c6))
* show invited members only what their project rights allow ([#3181](https://github.com/Heey-Global/verity/issues/3181)) ([d0284c1](https://github.com/Heey-Global/verity/commit/d0284c128a6553029fd32cbb890e705facbd10bb))


### Bug Fixes

* **mobile:** keep the app running on render errors and record fatal JS crashes ([#3218](https://github.com/Heey-Global/verity/issues/3218)) ([e339177](https://github.com/Heey-Global/verity/commit/e339177388efd9d8ace20cf00a2062423993a6f2))
* **mobile:** remember dismissed running server hints ([#3206](https://github.com/Heey-Global/verity/issues/3206)) ([e1a1cbc](https://github.com/Heey-Global/verity/commit/e1a1cbc6c21a3bd9b5488737529d7acb57c3a227))
* **mobile:** stack secret approval flow so names are never truncated ([#3212](https://github.com/Heey-Global/verity/issues/3212)) ([67e807f](https://github.com/Heey-Global/verity/commit/67e807f62f74ef00bc7d49b5b4fa7636c7598553))
* **session:** keep the open pull request visible in chat ([#3160](https://github.com/Heey-Global/verity/issues/3160)) ([a0e3a54](https://github.com/Heey-Global/verity/commit/a0e3a545656b7c52f8a6bbc95823ce14f50ea3c6))
* show invited members only the connectors that run for them ([#3197](https://github.com/Heey-Global/verity/issues/3197)) ([6c00eb6](https://github.com/Heey-Global/verity/commit/6c00eb605e576b4589bbbc7c69a7dbffcca0bc5f))

## [1.98.0](https://github.com/Heey-Global/verity/compare/mobile-v1.97.0...mobile-v1.98.0) (2026-12-01)


### Features

* **live:** announce branch changes of open sessions in their session row ([#3022](https://github.com/Heey-Global/verity/issues/3022)) ([b265c2a](https://github.com/Heey-Global/verity/commit/b265c2a8baef386a85367ffeed46445c61200e40))
* **live:** announce changes that reach the overview only as invalidations ([#3028](https://github.com/Heey-Global/verity/issues/3028)) ([4f05bb9](https://github.com/Heey-Global/verity/commit/4f05bb97e1f19a41542b4fa34a413b421d00785f))
* **live:** announce server attention to administrators on a server topic ([#3016](https://github.com/Heey-Global/verity/issues/3016)) ([04f6e3c](https://github.com/Heey-Global/verity/commit/04f6e3c65ee7802af54a9bb4c80e094ab6e73c3b))
* **live:** stop watching overview routes that topics cover live ([#3031](https://github.com/Heey-Global/verity/issues/3031)) ([7118659](https://github.com/Heey-Global/verity/commit/71186595234a7a25aac43b0c45d98e3a5eb0d00f))
* **mobile:** move the server widget to the end of Home and draw it as meters ([#3048](https://github.com/Heey-Global/verity/issues/3048)) ([294e125](https://github.com/Heey-Global/verity/commit/294e125faa6cfd49cce54c4bb6dae4473604078b))
* **mobile:** show the project name in the session header ([#3075](https://github.com/Heey-Global/verity/issues/3075)) ([7159797](https://github.com/Heey-Global/verity/commit/7159797c23d35087ee48abb7d143f4f245b10e85))
* **mockups:** show HTML mockups whole and swipeable like pictures ([#3083](https://github.com/Heey-Global/verity/issues/3083)) ([55923ff](https://github.com/Heey-Global/verity/commit/55923ffd66ef8500e69d8ee7a26619332a14469a))
* **network-shares:** browse and change network share folders in the session file explorer ([#3118](https://github.com/Heey-Global/verity/issues/3118)) ([af27d69](https://github.com/Heey-Global/verity/commit/af27d694cc13fab81476059c8876dfb9b03c9fb1))
* **network-shares:** give agents SMB folders granted per project ([#3015](https://github.com/Heey-Global/verity/issues/3015)) ([9e36826](https://github.com/Heey-Global/verity/commit/9e368263b01bd8b2aa829b9dee915ba7eda169c4))
* **network-shares:** let agents create folders and rename, move and delete items ([#3032](https://github.com/Heey-Global/verity/issues/3032)) ([955aaaf](https://github.com/Heey-Global/verity/commit/955aaafae88e1e8d9872c8d30bcd2a4c9adccbfe))
* **network-shares:** set network folder access per team member ([#3089](https://github.com/Heey-Global/verity/issues/3089)) ([8fd36cc](https://github.com/Heey-Global/verity/commit/8fd36cc24b83abab376cb1f21e0bc76900d0cbb7))
* **qa:** show what QA does in plain words, open its chat anytime, and keep QA beside the project on wide screens ([#3084](https://github.com/Heey-Global/verity/issues/3084)) ([59badf8](https://github.com/Heey-Global/verity/commit/59badf897afafa3b9ef971ec16c1b98c380ba487))


### Bug Fixes

* **live:** keep the last pull request status while a refresh is out ([#3049](https://github.com/Heey-Global/verity/issues/3049)) ([1ee8695](https://github.com/Heey-Global/verity/commit/1ee8695d0f5501ce89d320e835f2ed5ff67821d3))
* **mobile:** align server resources with the Home bottom edge ([#3080](https://github.com/Heey-Global/verity/issues/3080)) ([a6723d8](https://github.com/Heey-Global/verity/commit/a6723d89c5417fa8307a748eb905d1f001708311))
* **mobile:** anchor Home server resources to the bottom ([#3077](https://github.com/Heey-Global/verity/issues/3077)) ([121f358](https://github.com/Heey-Global/verity/commit/121f358b663af3250b06c2d3b4ab72c98b8f6f09))
* **mobile:** show network share access button labels ([#3155](https://github.com/Heey-Global/verity/issues/3155)) ([78dbc01](https://github.com/Heey-Global/verity/commit/78dbc01a5b2c1df503f540f257ff94c8e8aba001))
* **network-shares:** treat a new account as a new target and harden the follow-ups ([#3027](https://github.com/Heey-Global/verity/issues/3027)) ([d917906](https://github.com/Heey-Global/verity/commit/d917906a82c34bd1b069baa10c2c470b45a49cd5))
* **release:** close undeliverable OTA release PRs and surface OTA update status ([#3025](https://github.com/Heey-Global/verity/issues/3025)) ([f336eee](https://github.com/Heey-Global/verity/commit/f336eee52b0dd90384ad20aaf74aa01d21c944d8))
* **session:** filter completed PRs and align dismiss button ([#3082](https://github.com/Heey-Global/verity/issues/3082)) ([866798c](https://github.com/Heey-Global/verity/commit/866798c99f5ef90a5464213966b3039e36cad3e8))
* **web:** show the app version and server release notes ([#3123](https://github.com/Heey-Global/verity/issues/3123)) ([85bcdeb](https://github.com/Heey-Global/verity/commit/85bcdebc8fa68da629d8310190f661bc423f73ef))


### Performance Improvements

* **mobile:** follow sessions without a project on their own topic ([#3148](https://github.com/Heey-Global/verity/issues/3148)) ([5ae636b](https://github.com/Heey-Global/verity/commit/5ae636b5f20e38c2de7dfcdd291c7e71a169b87f))
* **mobile:** keep content-addressed images once downloaded over a pinned connection ([#3158](https://github.com/Heey-Global/verity/issues/3158)) ([c8ef782](https://github.com/Heey-Global/verity/commit/c8ef782b80b1d1ef60ad317cc7b0dcfbcad80dad))

## [1.97.0](https://github.com/Heey-Global/verity/compare/mobile-v1.96.0...mobile-v1.97.0) (2026-11-27)


### Features

* **assistant:** decide Verity's handoffs on their card in the panel ([#2976](https://github.com/Heey-Global/verity/issues/2976)) ([b80cef1](https://github.com/Heey-Global/verity/commit/b80cef198a7ffbe3d5511a1f4fbf258d9f217afb))
* **live:** announce projects entering and leaving the overview on a collection topic ([#3000](https://github.com/Heey-Global/verity/issues/3000)) ([e70a485](https://github.com/Heey-Global/verity/commit/e70a48581c0fa5daa798a96632b3463c87c946ea))
* **live:** publish session status as session.summary events ([#2972](https://github.com/Heey-Global/verity/issues/2972)) ([5d958b7](https://github.com/Heey-Global/verity/commit/5d958b7a6a3f0b0c8b880d346d93145fc2677efd))
* **live:** read a pull request fresh when its session is opened ([#2978](https://github.com/Heey-Global/verity/issues/2978)) ([373f2b3](https://github.com/Heey-Global/verity/commit/373f2b323bac523e9cecffe1ce56cc8372750587))
* show the server host's CPU, memory and disk below the Home list ([#3009](https://github.com/Heey-Global/verity/issues/3009)) ([b3f6bba](https://github.com/Heey-Global/verity/commit/b3f6bba435ae7e232290e8ba72dec6b6b51a7e52))


### Bug Fixes

* **mobile:** hide administrator actions in member settings ([#2991](https://github.com/Heey-Global/verity/issues/2991)) ([e7e1e80](https://github.com/Heey-Global/verity/commit/e7e1e80309860e19e28d1eaacd134c58f65cd3ad))
* **mobile:** verify permission before starting a meeting ([#2998](https://github.com/Heey-Global/verity/issues/2998)) ([3d7be2b](https://github.com/Heey-Global/verity/commit/3d7be2b2efda7e23c5369acafca999fcc6fc4084))


### Performance Improvements

* **server:** reuse unchanged session projections and measure overview revalidation ([#2957](https://github.com/Heey-Global/verity/issues/2957)) ([6169a5a](https://github.com/Heey-Global/verity/commit/6169a5ad1d511fb690e989dfb5f35ff8458ca18f))

## [1.96.0](https://github.com/Heey-Global/verity/compare/mobile-v1.95.0...mobile-v1.96.0) (2026-11-26)


### Features

* **doppler:** support multiple connections and project bindings ([#2885](https://github.com/Heey-Global/verity/issues/2885)) ([cf7bf80](https://github.com/Heey-Global/verity/commit/cf7bf805b056761854ec0ec148b61e747ff39b4d))
* **live:** list Home's projects from the shared overview store ([#2952](https://github.com/Heey-Global/verity/issues/2952)) ([af0af37](https://github.com/Heey-Global/verity/commit/af0af37dbe3e639ac81283ba6333256313e3ec38))
* **live:** list Home's sessions from the shared overview store ([#2961](https://github.com/Heey-Global/verity/issues/2961)) ([575a33c](https://github.com/Heey-Global/verity/commit/575a33c16b2d47217e69046cac437907785f16d5))
* **live:** publish answered requests and Quick Actions as domain events ([#2923](https://github.com/Heey-Global/verity/issues/2923)) ([e113832](https://github.com/Heey-Global/verity/commit/e113832566aaddbb110917efad5ef4c8be9d3616))
* **live:** publish pull request status as domain events ([#2936](https://github.com/Heey-Global/verity/issues/2936)) ([de60722](https://github.com/Heey-Global/verity/commit/de60722b8da8c62d4678668d46d797b0e61b1877))
* **live:** publish sandbox lifecycle, update and project changes as domain events ([#2930](https://github.com/Heey-Global/verity/issues/2930)) ([c5c3e10](https://github.com/Heey-Global/verity/commit/c5c3e10f68b3e20d8b112972ea4295001c94cfd0))
* **live:** share one overview store and topic subscription across views ([#2944](https://github.com/Heey-Global/verity/issues/2944)) ([06dbb09](https://github.com/Heey-Global/verity/commit/06dbb094e2239844c736d789771180aa5795915f))
* **live:** show the project page from one shared overview store ([#2947](https://github.com/Heey-Global/verity/issues/2947)) ([1fa343d](https://github.com/Heey-Global/verity/commit/1fa343dc604b35a014f41b120c521a4ee8af19eb))
* **live:** show the session's pull request and project list from the shared overview store ([#2969](https://github.com/Heey-Global/verity/issues/2969)) ([a29c729](https://github.com/Heey-Global/verity/commit/a29c72908932bbdc0923aafec3b40265009c727e))
* **mobile:** keep session requests in the transcript ([#2945](https://github.com/Heey-Global/verity/issues/2945)) ([65b6d0a](https://github.com/Heey-Global/verity/commit/65b6d0a8e6b507f69a2a52c070b4f9b1ba59e7ed))
* **mobile:** select multiple recent images in the add menu ([#2858](https://github.com/Heey-Global/verity/issues/2858)) ([373122b](https://github.com/Heey-Global/verity/commit/373122b10d38f1565d5fae671abf2c850e6a84a4))
* **mockups:** support interactive HTML reviews ([#2865](https://github.com/Heey-Global/verity/issues/2865)) ([127c0be](https://github.com/Heey-Global/verity/commit/127c0be76807ca510ce1b55142344a6ae979ae23))
* **server:** count outbound calls per target and cause ([#2910](https://github.com/Heey-Global/verity/issues/2910)) ([7d8c7ca](https://github.com/Heey-Global/verity/commit/7d8c7ca1df5531fb6dcf609b4d5e299e7e5b7837))
* **server:** in-memory server monitoring and diagnostic report ([#2905](https://github.com/Heey-Global/verity/issues/2905)) ([f2febee](https://github.com/Heey-Global/verity/commit/f2febee15153fd1c1561e87971252460acfd3164))
* **team:** address session requests to the person who asked ([#2840](https://github.com/Heey-Global/verity/issues/2840)) ([56ea677](https://github.com/Heey-Global/verity/commit/56ea677902c258a441d6cc44013cce234cf95db2))


### Bug Fixes

* **mobile:** keep approval buttons reachable above long requests ([#2943](https://github.com/Heey-Global/verity/issues/2943)) ([2561cc0](https://github.com/Heey-Global/verity/commit/2561cc07d251793d96a8d6129bbe8728e0833aec))
* **mobile:** keep project rename input visible ([#2854](https://github.com/Heey-Global/verity/issues/2854)) ([9e384ff](https://github.com/Heey-Global/verity/commit/9e384ff5089a2b4fb990c938019e7b604b9f1545))
* **mobile:** keep project requests from covering the session chat ([#2912](https://github.com/Heey-Global/verity/issues/2912)) ([35d98ca](https://github.com/Heey-Global/verity/commit/35d98caca724d0d4746c5996b470c212ed5bf2c1))
* **mobile:** reduce secret approval card text size ([#2855](https://github.com/Heey-Global/verity/issues/2855)) ([5e1d795](https://github.com/Heey-Global/verity/commit/5e1d795e070b1bf36026aee79f9aaa938ffbdbe8))
* **mobile:** stop hidden session screens from polling secret approvals ([#2925](https://github.com/Heey-Global/verity/issues/2925)) ([413427a](https://github.com/Heey-Global/verity/commit/413427a8c0cdd5ef945b2ce5f00c6746d2eaf2a3))
* **performance:** reduce polling and unblock branch reads ([#2951](https://github.com/Heey-Global/verity/issues/2951)) ([7288001](https://github.com/Heey-Global/verity/commit/728800100176025e08a250c4a8da80e9acfccbb4))
* **secrets:** shorten approval cards and hide legacy chat notices ([#2842](https://github.com/Heey-Global/verity/issues/2842)) ([681fb88](https://github.com/Heey-Global/verity/commit/681fb88a4eb072fae1250e7627ecc22d1f6506af))
* **secrets:** streamline approval cards and continuation in chat ([#2825](https://github.com/Heey-Global/verity/issues/2825)) ([2a280d2](https://github.com/Heey-Global/verity/commit/2a280d2dbe595cb30c73316328bba91817aeb2f7))
* **session:** show pull requests across repositories ([#2847](https://github.com/Heey-Global/verity/issues/2847)) ([36c03bc](https://github.com/Heey-Global/verity/commit/36c03bcea2d032d7d0af781ac8b60c980e52c9ec))
* **tasks:** leave dropped and older done tasks out of the default list ([#2935](https://github.com/Heey-Global/verity/issues/2935)) ([099f663](https://github.com/Heey-Global/verity/commit/099f66331ca7a8e4570f823822c8dba8129b9f96))
* **tasks:** load only the tasks a view shows, and only while it is open ([#2928](https://github.com/Heey-Global/verity/issues/2928)) ([b44359b](https://github.com/Heey-Global/verity/commit/b44359b9977a2d26dcd778520294816634bd1e26))


### Performance Improvements

* **live:** compress and revalidate overview reads, settle Home cards ([#2909](https://github.com/Heey-Global/verity/issues/2909)) ([a8dd0ff](https://github.com/Heey-Global/verity/commit/a8dd0ffec4d3fa8b9cb5f799457780ff2ba954a5))

## [1.95.0](https://github.com/Heey-Global/verity/compare/mobile-v1.94.0...mobile-v1.95.0) (2026-11-22)


### Features

* **assistant:** read back the outcome of the assistant's own handoffs ([#2759](https://github.com/Heey-Global/verity/issues/2759)) ([4c6f844](https://github.com/Heey-Global/verity/commit/4c6f844fb9367cfe85817b8e9fe574b5a360be7e))
* **home:** keep recent sessions reachable below results ([#2721](https://github.com/Heey-Global/verity/issues/2721)) ([7592a38](https://github.com/Heey-Global/verity/commit/7592a381abb27a85702eb55a71608e1778937745))
* **knowledge:** manage Shared and project knowledge in one file explorer ([#2740](https://github.com/Heey-Global/verity/issues/2740)) ([f68bbb6](https://github.com/Heey-Global/verity/commit/f68bbb6c4f6de5166bff135134e93e537fe40736))
* **mobile:** explain the AI account as the next step after joining ([#2771](https://github.com/Heey-Global/verity/issues/2771)) ([c2f07c0](https://github.com/Heey-Global/verity/commit/c2f07c0f99c3c28eb016c2d22c5f6dff48172343))
* **mobile:** make the floating V the only way to Verity and open Shared knowledge from Home ([#2725](https://github.com/Heey-Global/verity/issues/2725)) ([67808b3](https://github.com/Heey-Global/verity/commit/67808b3184ce31e03436c53b336d1b6c005f82c9))
* **mobile:** open linked sessions from header chips ([#2722](https://github.com/Heey-Global/verity/issues/2722)) ([b23965c](https://github.com/Heey-Global/verity/commit/b23965ca0a0b9b890506104127930e67c4f707e9))
* **mobile:** recent images and connector switches in the composer's add menu ([#2812](https://github.com/Heey-Global/verity/issues/2812)) ([f74b5d8](https://github.com/Heey-Global/verity/commit/f74b5d83bf4e9d47c20368b757cefb2dedd41583))
* **mobile:** scan a team invitation QR code when joining a project ([#2688](https://github.com/Heey-Global/verity/issues/2688)) ([47b1b98](https://github.com/Heey-Global/verity/commit/47b1b98a8843df306cab32a8af94fc862d754cab))
* **mobile:** show session collaboration in the session header ([#2805](https://github.com/Heey-Global/verity/issues/2805)) ([dac29b5](https://github.com/Heey-Global/verity/commit/dac29b52eaa6d5ff1ad88892d3fa89801b51a74b))
* **mobile:** show the project's state on its page as on its card ([#2774](https://github.com/Heey-Global/verity/issues/2774)) ([f2c6bf1](https://github.com/Heey-Global/verity/commit/f2c6bf13e32585d341bc396fdbf69ac6e66a709c))
* **projects:** require consent before delivering project inquiries ([d3621b6](https://github.com/Heey-Global/verity/commit/d3621b676dad56264b00f95a5da88979f37d724a))
* **qa:** give every coding project its own QA role ([#2762](https://github.com/Heey-Global/verity/issues/2762)) ([442934b](https://github.com/Heey-Global/verity/commit/442934b47b7fc795627ec4932b4e81d5ebac76a7))
* **team:** add the project Code permission ([#2819](https://github.com/Heey-Global/verity/issues/2819)) ([dcf1a9d](https://github.com/Heey-Global/verity/commit/dcf1a9d1cfdf909c51e1fe7d3b6bc345ca6f170f))


### Bug Fixes

* **approvals:** persist pending firewall and secret requests ([#2738](https://github.com/Heey-Global/verity/issues/2738)) ([5668d42](https://github.com/Heey-Global/verity/commit/5668d42743f277465dff58dcd451cd9a4dd0e463))
* **home:** rank recent sessions by message activity ([#2808](https://github.com/Heey-Global/verity/issues/2808)) ([e70f36f](https://github.com/Heey-Global/verity/commit/e70f36faf7c96689817ee675aee6359902ebcd48))
* **mcp-apps:** serve isolated documents outside the parent CSP ([#2744](https://github.com/Heey-Global/verity/issues/2744)) ([a46a824](https://github.com/Heey-Global/verity/commit/a46a8245bd094999408edd50269c3d6fbf7cbbe5))
* **mcp:** reach tailnet and private MCP servers and explain setup failures ([#2704](https://github.com/Heey-Global/verity/issues/2704)) ([0ca6992](https://github.com/Heey-Global/verity/commit/0ca6992601f127da47e403568af432801d8a807d))
* **mobile:** align server update check with app card ([#2768](https://github.com/Heey-Global/verity/issues/2768)) ([21ae0e6](https://github.com/Heey-Global/verity/commit/21ae0e6d122c1b458f14bd38803a1742e4fb476b))
* **mobile:** bound permission content in work list cards ([#2719](https://github.com/Heey-Global/verity/issues/2719)) ([47c59c6](https://github.com/Heey-Global/verity/commit/47c59c61f3c00cfb09c655ab3d1dbef1f3823f2c))
* **mobile:** collapse the pinned plan after sending decision answers ([#2729](https://github.com/Heey-Global/verity/issues/2729)) ([7cf712c](https://github.com/Heey-Global/verity/commit/7cf712cc677d3fbeefca1df5c85c0da399a8015b))
* **mobile:** keep command approvals compact in overview ([#2672](https://github.com/Heey-Global/verity/issues/2672)) ([b838899](https://github.com/Heey-Global/verity/commit/b838899ddf6caa5bc0f7f2612be9f03ed1e5ab96))
* **mobile:** keep every pending permission answerable in the session ([#2731](https://github.com/Heey-Global/verity/issues/2731)) ([8f0e8e1](https://github.com/Heey-Global/verity/commit/8f0e8e168c3358e9d96b4b3c9318255984572150))
* **mobile:** keep permission overviews readable and complete ([#2778](https://github.com/Heey-Global/verity/issues/2778)) ([6a8c2bc](https://github.com/Heey-Global/verity/commit/6a8c2bc655afd03e10789cbec03a2682d98115dd))
* **mobile:** lead every Needs you entry with the session tile ([#2754](https://github.com/Heey-Global/verity/issues/2754)) ([399c635](https://github.com/Heey-Global/verity/commit/399c635b37eee775c9e0065dd4e5ba66d01791c1))
* **mobile:** light the whole row while a row with an action or answers is pressed ([#2685](https://github.com/Heey-Global/verity/issues/2685)) ([1ce3ce8](https://github.com/Heey-Global/verity/commit/1ce3ce8d7a198429239047462ee03915cb5c121a))
* **mobile:** stop team joins failing on React Native's AbortSignal ([#2687](https://github.com/Heey-Global/verity/issues/2687)) ([836e47e](https://github.com/Heey-Global/verity/commit/836e47edaf241a4ce8ac06d6a6097bba09ff2878))
* **server:** read Claude's sign-in URL once from its terminal hyperlink ([#2770](https://github.com/Heey-Global/verity/issues/2770)) ([9c222bd](https://github.com/Heey-Global/verity/commit/9c222bdeae5a3732ff7a63363e8e64bf5b4401fe))
* **settings:** consolidate AI accounts without reconnecting ([#2637](https://github.com/Heey-Global/verity/issues/2637)) ([0a6bc82](https://github.com/Heey-Global/verity/commit/0a6bc8267d8ab7bcd8de8a7c3ac0dee12f76be56))
* **team:** report missing team sharing instead of waiting for a link forever ([#2686](https://github.com/Heey-Global/verity/issues/2686)) ([336a83d](https://github.com/Heey-Global/verity/commit/336a83d07e66654e4b866649bda2231289be32e8))

## [1.94.0](https://github.com/Heey-Global/verity/compare/mobile-v1.93.0...mobile-v1.94.0) (2026-11-16)


### Bug Fixes

* **mobile:** load a speech model with fewer compute units after it crashed the app ([#2597](https://github.com/Heey-Global/verity/issues/2597)) ([1078afd](https://github.com/Heey-Global/verity/commit/1078afd137955733f6409f16231161107d2844ed))
* **sandbox:** recover services across nightly and manual updates ([#2623](https://github.com/Heey-Global/verity/issues/2623)) ([1638a2e](https://github.com/Heey-Global/verity/commit/1638a2e2a41b86ee49d753af98bd9d5daff43e8a))
* **server:** restore missing code workspaces before session turns ([#2619](https://github.com/Heey-Global/verity/issues/2619)) ([8f7d296](https://github.com/Heey-Global/verity/commit/8f7d29614f18918304550becbaecd89904ec55b2))
* **team:** persist app access before completing project joins ([#2629](https://github.com/Heey-Global/verity/issues/2629)) ([5f85785](https://github.com/Heey-Global/verity/commit/5f8578554f28cc1d04442189c7e07b9b4a4487b1))

## [1.93.0](https://github.com/Heey-Global/verity/compare/mobile-v1.92.0...mobile-v1.93.0) (2026-11-15)


### Features

* **mobile:** show server updates and outages once, in a central connection bar ([#2562](https://github.com/Heey-Global/verity/issues/2562)) ([7c1dc2b](https://github.com/Heey-Global/verity/commit/7c1dc2bf60b0d7bba178a50a023481182c017473))
* project team invitations and per-person execution ([#2579](https://github.com/Heey-Global/verity/issues/2579)) ([ef49ce4](https://github.com/Heey-Global/verity/commit/ef49ce466a6caeb2309b81cc6f6e03ac1a9c539f))


### Bug Fixes

* **mobile:** end a live meeting on the server when its recorder cannot stop it ([#2596](https://github.com/Heey-Global/verity/issues/2596)) ([785ce7d](https://github.com/Heey-Global/verity/commit/785ce7ddc89d24734714f6a11a6925b9f2da1cdd))
* **mobile:** end live meetings whose recording device is gone ([#2592](https://github.com/Heey-Global/verity/issues/2592)) ([daf328f](https://github.com/Heey-Global/verity/commit/daf328f541c0436707593c20fddb482a70263356))

## [1.92.0](https://github.com/Heey-Global/verity/compare/mobile-v1.91.0...mobile-v1.92.0) (2026-11-13)


### Features

* **meetings:** show online join progress and fix stale meeting state ([#2554](https://github.com/Heey-Global/verity/issues/2554)) ([539d90d](https://github.com/Heey-Global/verity/commit/539d90d2112effb8f8aa5e43e06509230ca48f1a))


### Bug Fixes

* **mobile:** draw Home and project work lists with one set of mechanics ([#2553](https://github.com/Heey-Global/verity/issues/2553)) ([c756445](https://github.com/Heey-Global/verity/commit/c7564450d414438e599f4bec52ad6ae1c00e4439))
* **mobile:** keep project reorder attached across tab switches ([#2540](https://github.com/Heey-Global/verity/issues/2540)) ([7f11985](https://github.com/Heey-Global/verity/commit/7f119853e500302bb2b3bed8c6a640426d0b61b6))
* **mobile:** steady attach menu Google section and fully selected Needs you entries ([#2551](https://github.com/Heey-Global/verity/issues/2551)) ([dce1fc4](https://github.com/Heey-Global/verity/commit/dce1fc44e8694b2f601c9f1ff0d648f20182ea0d))

## [1.91.0](https://github.com/Heey-Global/verity/compare/mobile-v1.90.0...mobile-v1.91.0) (2026-11-12)


### Features

* **mobile:** unify project card states and agent marks ([#2534](https://github.com/Heey-Global/verity/issues/2534)) ([1e9ee51](https://github.com/Heey-Global/verity/commit/1e9ee51c65d48ea344b5d351bd98e112e77cfebf))


### Bug Fixes

* **meetings:** recover stalled finalization and serialize model loading ([#2535](https://github.com/Heey-Global/verity/issues/2535)) ([e657b61](https://github.com/Heey-Global/verity/commit/e657b61a4ec4c4a53df84673c86b06604e43460a))
* **mobile:** reorder project cards with a long press ([#2531](https://github.com/Heey-Global/verity/issues/2531)) ([f9977c9](https://github.com/Heey-Global/verity/commit/f9977c903fdab07f975d0082fd6395ff93d18a7a))
* **sandbox:** resume automatic repairs without interrupting active work ([#2536](https://github.com/Heey-Global/verity/issues/2536)) ([1711810](https://github.com/Heey-Global/verity/commit/171181013a97c4b3d410906e698bc33f5fa6c90e))

## [1.90.0](https://github.com/Heey-Global/verity/compare/mobile-v1.89.0...mobile-v1.90.0) (2026-11-11)


### Features

* **claude:** replace Fable 5.1 with Fable 5.2 ([#2514](https://github.com/Heey-Global/verity/issues/2514)) ([3a38c5c](https://github.com/Heey-Global/verity/commit/3a38c5c0b6b9287221095c50d2bf2de916c4a0eb))
* **projects:** add independent names and inline profile editing ([#2462](https://github.com/Heey-Global/verity/issues/2462)) ([7b495e9](https://github.com/Heey-Global/verity/commit/7b495e944a8dbaf6c46b6db89a3623debc7e7b73))


### Bug Fixes

* **mobile:** detect one-way upstream stalls and recheck remembered direct routes ([#2521](https://github.com/Heey-Global/verity/issues/2521)) ([1485808](https://github.com/Heey-Global/verity/commit/1485808dcfea58e87570363b915d5636e97d56dc))
* **mobile:** keep session categories stable across Home and projects ([#2487](https://github.com/Heey-Global/verity/issues/2487)) ([792fbe3](https://github.com/Heey-Global/verity/commit/792fbe3ca0d6c9325e575d2d3c591f3b79992733))
* **mobile:** prioritize working status over unread indicators ([#2486](https://github.com/Heey-Global/verity/issues/2486)) ([e112f8b](https://github.com/Heey-Global/verity/commit/e112f8b63b40da69140877a0d4a26c3f050b99a9))
* **mobile:** restore explicit project sorting mode ([#2518](https://github.com/Heey-Global/verity/issues/2518)) ([150f154](https://github.com/Heey-Global/verity/commit/150f15470a831c70a7883079846c61b9bda3a134))
* **mobile:** retain selected recording across reconnects ([#2474](https://github.com/Heey-Global/verity/issues/2474)) ([6962259](https://github.com/Heey-Global/verity/commit/6962259e7932c616dc98baf19d373d84a066e772))
* **server:** report sandbox update attempts truthfully and back off failed recreates ([#2498](https://github.com/Heey-Global/verity/issues/2498)) ([c4c2f9c](https://github.com/Heey-Global/verity/commit/c4c2f9cd95cf45a5a903661ae576eb6fb0b9e4b0))

## [1.89.0](https://github.com/Heey-Global/verity/compare/mobile-v1.88.0...mobile-v1.89.0) (2026-11-09)


### Features

* **knowledge:** rename Sources entries and share swipe actions across lists ([#2434](https://github.com/Heey-Global/verity/issues/2434)) ([9ae4c6b](https://github.com/Heey-Global/verity/commit/9ae4c6b21f0e382a06a142485134532c0420dc88))
* **mobile:** show working, new and waiting signals on project cards ([#2435](https://github.com/Heey-Global/verity/issues/2435)) ([e61ac5e](https://github.com/Heey-Global/verity/commit/e61ac5ec9b98d47793be22718cc7ea1c85942243))


### Bug Fixes

* **mobile:** match project cards to session list width ([#2438](https://github.com/Heey-Global/verity/issues/2438)) ([cb7103f](https://github.com/Heey-Global/verity/commit/cb7103fdb1c074dd8e2b7a8411c8400c1e7b78ff))
* **mobile:** unify live session groups across Home and projects ([#2439](https://github.com/Heey-Global/verity/issues/2439)) ([cd9747b](https://github.com/Heey-Global/verity/commit/cd9747bb1c821b7b7e5d04984bbd24acf8357dfb))
* **server:** wait for sandbox agent connections before starting a turn ([#2432](https://github.com/Heey-Global/verity/issues/2432)) ([e4f2cfe](https://github.com/Heey-Global/verity/commit/e4f2cfeeb7c5b8715b084605128d0231aeaa280d))

## [1.88.0](https://github.com/Heey-Global/verity/compare/mobile-v1.87.0...mobile-v1.88.0) (2026-11-08)


### Bug Fixes

* **mobile:** highlight the complete selected session row ([#2427](https://github.com/Heey-Global/verity/issues/2427)) ([479361b](https://github.com/Heey-Global/verity/commit/479361bda6e8986eb50ab590cc2885c654b6f5b3))
* **mobile:** return reselected tabs to their root ([#2429](https://github.com/Heey-Global/verity/issues/2429)) ([8af19f1](https://github.com/Heey-Global/verity/commit/8af19f194f17a68807cf6ce83e049ea0d526a136))
* **watch:** align branding and add actionable Home items ([#2430](https://github.com/Heey-Global/verity/issues/2430)) ([146926d](https://github.com/Heey-Global/verity/commit/146926d7edb7959925d93467a4cce829dd3936d5))

## [1.87.0](https://github.com/Heey-Global/verity/compare/mobile-v1.86.0...mobile-v1.87.0) (2026-11-08)


### Features

* **files:** unify swipe actions and simplify knowledge navigation ([#2393](https://github.com/Heey-Global/verity/issues/2393)) ([7dd390d](https://github.com/Heey-Global/verity/commit/7dd390d537a9fa404e15d68b2d70d8065e888a14))
* **instructions:** show repository AGENTS.md beside project Instructions ([#2381](https://github.com/Heey-Global/verity/issues/2381)) ([17f7cd6](https://github.com/Heey-Global/verity/commit/17f7cd646124c208d1579f5d6c9ff58324fcc289))
* **knowledge:** let agents propose Wiki changes for review ([#2412](https://github.com/Heey-Global/verity/issues/2412)) ([0d61e4f](https://github.com/Heey-Global/verity/commit/0d61e4fedf2f34da808f7bf0dc82f485d7431322))
* **knowledge:** let the Wiki explain itself and set it up with the user ([#2404](https://github.com/Heey-Global/verity/issues/2404)) ([36f082e](https://github.com/Heey-Global/verity/commit/36f082e2f45f82d48b160b8d3bd6cde869992c08))
* **mobile:** list Wiki, Sources, Tasks and Security under project Content ([#2366](https://github.com/Heey-Global/verity/issues/2366)) ([19db886](https://github.com/Heey-Global/verity/commit/19db886425b96a7e787d13eb67ed0c8baba09018))
* **mobile:** offer a deleted project session for its Wiki ([#2421](https://github.com/Heey-Global/verity/issues/2421)) ([5c5e72e](https://github.com/Heey-Global/verity/commit/5c5e72e56a0bf4fe57c0b46551e0f27a92e6cb62))
* **mobile:** open the project Wiki on a start page with readable, linked pages ([#2380](https://github.com/Heey-Global/verity/issues/2380)) ([a616825](https://github.com/Heey-Global/verity/commit/a616825d76b8bdc2429ec400da1510bcfc532bd9))
* **mobile:** show Verity as one conversation and list Home items on the Watch ([#2418](https://github.com/Heey-Global/verity/issues/2418)) ([a0e79ba](https://github.com/Heey-Global/verity/commit/a0e79bac7e8f4a52a03a6a8505e0986b80cc4237))
* **mobile:** sink merged sessions and append status changes to their tier ([#2378](https://github.com/Heey-Global/verity/issues/2378)) ([4287a7a](https://github.com/Heey-Global/verity/commit/4287a7a46e50a776f8b49a55bf63aec59b6772c9))
* **mockups:** enlarge a screen from the review to full size ([#2402](https://github.com/Heey-Global/verity/issues/2402)) ([29f6cc3](https://github.com/Heey-Global/verity/commit/29f6cc37b1bde9d74afc1f4449e92bb490311826))
* **mockups:** mark screens and end the review from the chat ([#2379](https://github.com/Heey-Global/verity/issues/2379)) ([8bc4cdf](https://github.com/Heey-Global/verity/commit/8bc4cdf273ee3733b60c81fc7b81425936d6de72))
* **projects:** allow one repository to back several projects ([#2377](https://github.com/Heey-Global/verity/issues/2377)) ([fa79ed1](https://github.com/Heey-Global/verity/commit/fa79ed1f1a3ceb8ed850e4945a6e387b9bf630f3))
* **project:** show repositories with their open pull requests ([#2413](https://github.com/Heey-Global/verity/issues/2413)) ([b5e3a69](https://github.com/Heey-Global/verity/commit/b5e3a69eb9ece0b7acab1b7bdd7145ef2e58dcdd))
* **tasks:** list issues of every project repository and hand tasks to Verity ([#2416](https://github.com/Heey-Global/verity/issues/2416)) ([27c28b6](https://github.com/Heey-Global/verity/commit/27c28b69440dda0b5d3da6964dd5d428b1d68aa9))


### Bug Fixes

* **meetings:** allow early calendar joins and keep link entry above keyboard ([#2389](https://github.com/Heey-Global/verity/issues/2389)) ([1b031f2](https://github.com/Heey-Global/verity/commit/1b031f27a908680fdb351a67c4a6bd0124df0e7f))
* **mobile:** append newly active sessions to stable work order ([#2376](https://github.com/Heey-Global/verity/issues/2376)) ([27c44d4](https://github.com/Heey-Global/verity/commit/27c44d4a09afb2f197e33433e008d607eea83d7e))
* **mobile:** avoid premature session inquiry errors and excessive polling ([#2368](https://github.com/Heey-Global/verity/issues/2368)) ([648895a](https://github.com/Heey-Global/verity/commit/648895a955d4bfb07227b90282642a3bdbe86de7))
* **mobile:** calm the Needs you answers and stop one answer locking all ([#2372](https://github.com/Heey-Global/verity/issues/2372)) ([d31e442](https://github.com/Heey-Global/verity/commit/d31e442b35db7276d4b43a7da86e788e440cdaef))
* **mobile:** hide deleted project sessions immediately ([#2367](https://github.com/Heey-Global/verity/issues/2367)) ([70a9673](https://github.com/Heey-Global/verity/commit/70a96730fd5bb1ee7e0e30f3507131a559337f73))
* **mobile:** keep needs-you subtitles readable and make answers look tappable ([#2405](https://github.com/Heey-Global/verity/issues/2405)) ([fbbc06a](https://github.com/Heey-Global/verity/commit/fbbc06a549051a82f75b277a5112b6125b0d9d22))
* **mobile:** keep session lists stable and include running CI ([#2406](https://github.com/Heey-Global/verity/issues/2406)) ([9ed0790](https://github.com/Heey-Global/verity/commit/9ed0790445631ddebea7cd7654d781a2252cd5ae))
* **mobile:** keep the plan card on screen and answer decisions together ([#2373](https://github.com/Heey-Global/verity/issues/2373)) ([46ebbb8](https://github.com/Heey-Global/verity/commit/46ebbb802d0dc774789d0bf53453ed3c15d1c1a7))
* **mobile:** make the usage ring read from 12 o'clock with a clear pace line ([#2369](https://github.com/Heey-Global/verity/issues/2369)) ([22f5688](https://github.com/Heey-Global/verity/commit/22f5688b8ea4a3418de2f9b139307231a4612c4e))
* **mobile:** match capture fields to the session composer ([#2414](https://github.com/Heey-Global/verity/issues/2414)) ([49901f9](https://github.com/Heey-Global/verity/commit/49901f96feb99893c0627dea4d88a4587e0dc7f8))
* **mobile:** show mockup reviews as blue action indicators ([#2403](https://github.com/Heey-Global/verity/issues/2403)) ([a7ff808](https://github.com/Heey-Global/verity/commit/a7ff808ff49ea9b0006a8225eb057973709fdcf4))
* **mobile:** unify Home replies and recover stale mockup reviews ([#2386](https://github.com/Heey-Global/verity/issues/2386)) ([7f5e330](https://github.com/Heey-Global/verity/commit/7f5e3309ccddcb15ba128ca8a6e273492118e7e1))
* **mobile:** unify vulnerabilities navigation and prevent header truncation ([#2400](https://github.com/Heey-Global/verity/issues/2400)) ([9428de9](https://github.com/Heey-Global/verity/commit/9428de9ec4c29c6880e0bf873ea6a9dde4e504bf))
* **sessions:** refresh pull request status during active turns ([#2371](https://github.com/Heey-Global/verity/issues/2371)) ([2e08681](https://github.com/Heey-Global/verity/commit/2e086813a957d379fc52485deca20240a3baca5f))
* **watch:** preserve original logo and reduce voice delivery latency ([#2419](https://github.com/Heey-Global/verity/issues/2419)) ([71f3ab0](https://github.com/Heey-Global/verity/commit/71f3ab0ce6a4bcbb89fe5a17554fa9dceab8effd))

## [1.86.0](https://github.com/Heey-Global/verity/compare/mobile-v1.85.0...mobile-v1.86.0) (2026-11-06)


### Features

* **assistant:** prepare and join live meetings from the calendar ([#2342](https://github.com/Heey-Global/verity/issues/2342)) ([3455a7a](https://github.com/Heey-Global/verity/commit/3455a7a38b49ed50e77566730f68ede48af0710d))
* **mobile:** add durable background meetings and live activities ([#2343](https://github.com/Heey-Global/verity/issues/2343)) ([7b6fd9b](https://github.com/Heey-Global/verity/commit/7b6fd9b4e1114eaa978c3a0e59ecc1c920587291))
* **mobile:** compact project page with a Now work list and visible plan approvals ([#2331](https://github.com/Heey-Global/verity/issues/2331)) ([773d4ac](https://github.com/Heey-Global/verity/commit/773d4accfbd498779779f80173c703740e8d0d04))
* **mobile:** navigable knowledge, Work markers, project security and readable approvals ([#2318](https://github.com/Heey-Global/verity/issues/2318)) ([fa1bc7c](https://github.com/Heey-Global/verity/commit/fa1bc7ca29894a859694353343665b202ed1720e))
* **mobile:** project tasks on the Overview and Verity's V and panel in the design system ([#2325](https://github.com/Heey-Global/verity/issues/2325)) ([ac461b8](https://github.com/Heey-Global/verity/commit/ac461b855197ffee24c333328760c29954a08fde))
* **mobile:** show agent usage as rings in the header and a fixed phone row ([#2340](https://github.com/Heey-Global/verity/issues/2340)) ([4f715e4](https://github.com/Heey-Global/verity/commit/4f715e40fa820ff1c77d0ae0ecb05115a5a50947))
* **mobile:** show pull request and agent state on Work list tiles ([#2338](https://github.com/Heey-Global/verity/issues/2338)) ([1e1c827](https://github.com/Heey-Global/verity/commit/1e1c827fb533ee9882bb13a27b5905beb6d9a889))
* **projects:** support multiple repositories and project inquiries ([#2341](https://github.com/Heey-Global/verity/issues/2341)) ([87acac9](https://github.com/Heey-Global/verity/commit/87acac95b1bd2b14537a94bc6edfe6d791d214fa))


### Bug Fixes

* **egress:** repair automatic Staging host assessment ([#2329](https://github.com/Heey-Global/verity/issues/2329)) ([bbd8fe4](https://github.com/Heey-Global/verity/commit/bbd8fe44b3e02457e1c083670e0e643a1357bb1b))
* **meetings:** skip summaries of empty meetings and log the online meeting data path ([#2344](https://github.com/Heey-Global/verity/issues/2344)) ([237654a](https://github.com/Heey-Global/verity/commit/237654ac3ccd271e4f76e00828d4c2b1ad434384))
* **mobile:** clear unread markers when opening project chats ([#2323](https://github.com/Heey-Global/verity/issues/2323)) ([6db99a4](https://github.com/Heey-Global/verity/commit/6db99a405a64ed8b94b33a8457571fa239c1abec))
* **mobile:** highlight the selected project session ([#2339](https://github.com/Heey-Global/verity/issues/2339)) ([38b4854](https://github.com/Heey-Global/verity/commit/38b4854a0dad20adc0eaff6895ce189623f46d48))
* **mobile:** remove vulnerability bar from sessions ([#2327](https://github.com/Heey-Global/verity/issues/2327)) ([9218d4b](https://github.com/Heey-Global/verity/commit/9218d4bf6228ff040d2f58e35159a7f549371be7))
* **mobile:** restore project session swipe actions ([#2328](https://github.com/Heey-Global/verity/issues/2328)) ([db74c64](https://github.com/Heey-Global/verity/commit/db74c64b2ebf93baa3891f9a4b11100875b92133))
* **mobile:** use supported speech recovery transcription options ([#2345](https://github.com/Heey-Global/verity/issues/2345)) ([4e66ed5](https://github.com/Heey-Global/verity/commit/4e66ed590e14bc06686ccee0c97ce943e25168ad))
* **pr:** clarify merge feedback and recover completed repairs ([#2337](https://github.com/Heey-Global/verity/issues/2337)) ([78be57c](https://github.com/Heey-Global/verity/commit/78be57ceb815dcbd3b8c1eb95cd8f751293f8f02))
* **security:** start vulnerability fixes directly and track progress ([#2330](https://github.com/Heey-Global/verity/issues/2330)) ([a596951](https://github.com/Heey-Global/verity/commit/a5969517ce292b5c5b9696db87664e984ef7764d))

## [1.85.0](https://github.com/Heey-Global/verity/compare/mobile-v1.84.0...mobile-v1.85.0) (2026-11-06)


### Features

* add Verity's page for cross-project knowledge ([#2289](https://github.com/Heey-Global/verity/issues/2289)) ([4c8d848](https://github.com/Heey-Global/verity/commit/4c8d84820e50a43c1c5b4f213efd28aca3331d16))
* **assistant:** talk to Verity from the V button and the Apple Watch ([#2298](https://github.com/Heey-Global/verity/issues/2298)) ([a14095a](https://github.com/Heey-Global/verity/commit/a14095a7da1515c92bbefaabaa6d0c9c3e51b363))
* **egress:** add destination controls and constrained package paths ([#2227](https://github.com/Heey-Global/verity/issues/2227)) ([96e6bee](https://github.com/Heey-Global/verity/commit/96e6bee6b2baaefd5b38208f4df1c529fbebc524))
* **egress:** provision managed control paths and explain readiness ([#2239](https://github.com/Heey-Global/verity/issues/2239)) ([6d23c17](https://github.com/Heey-Global/verity/commit/6d23c1700311f532943f9dad58b9bcaabda8d5d2))
* **meetings:** redesign meeting flow and allow discarding finished meetings ([#2247](https://github.com/Heey-Global/verity/issues/2247)) ([2720f51](https://github.com/Heey-Global/verity/commit/2720f512bf1fcc994934c7e18959e62ad6565bc7))
* **mobile:** add a project page to the new design preview ([#2277](https://github.com/Heey-Global/verity/issues/2277)) ([2e28b54](https://github.com/Heey-Global/verity/commit/2e28b547bae3874f85e995877a4da9d8dcdbf106))
* **mobile:** add Home as an inbox behind a preview switch ([#2222](https://github.com/Heey-Global/verity/issues/2222)) ([eacc872](https://github.com/Heey-Global/verity/commit/eacc872449fa1604ee754e32d77f3997e253b0af))
* **mobile:** clarify connection diagnostic tests and recovery ([#2266](https://github.com/Heey-Global/verity/issues/2266)) ([5e43ac7](https://github.com/Heey-Global/verity/commit/5e43ac7c1d7848390a14a4cdba8a52973cb8ef7c))
* **mobile:** show projects as compact cards in the new design ([#2283](https://github.com/Heey-Global/verity/issues/2283)) ([03ee51a](https://github.com/Heey-Global/verity/commit/03ee51aa3052a13ad4543b9983d707f366faeb64))
* **mockups:** add design review rounds before implementation ([#2295](https://github.com/Heey-Global/verity/issues/2295)) ([b77eae1](https://github.com/Heey-Global/verity/commit/b77eae10c57c6cb1564e01e030ae7a917fa3e398))
* per-person overview state and dismissible Home items ([#2238](https://github.com/Heey-Global/verity/issues/2238)) ([4dd3914](https://github.com/Heey-Global/verity/commit/4dd391455ed50e86d8454b9db174917a01525999))
* **planning:** structured specs and mockups from real app components ([#2279](https://github.com/Heey-Global/verity/issues/2279)) ([1485be0](https://github.com/Heey-Global/verity/commit/1485be00bf71aa08a0d5fbb0293ab606a4f1089b))


### Bug Fixes

* **egress:** expose retrofit status and recover interrupted renewal ([#2253](https://github.com/Heey-Global/verity/issues/2253)) ([a0c904e](https://github.com/Heey-Global/verity/commit/a0c904eb4aa073c04ab9d37bb6f7caf1246eedc6))
* **knowledge:** clarify unavailable Wiki errors ([#2264](https://github.com/Heey-Global/verity/issues/2264)) ([cd4fdff](https://github.com/Heey-Global/verity/commit/cd4fdffe559809f7b56ef92677bbb854ecfe8aed))
* **knowledge:** simplify Wiki navigation and sync notices ([#2242](https://github.com/Heey-Global/verity/issues/2242)) ([c7efb3f](https://github.com/Heey-Global/verity/commit/c7efb3fc2c8f5069f9cfc4639a75e7209af714b1))
* **mobile:** keep overview hooks before loading returns ([#2288](https://github.com/Heey-Global/verity/issues/2288)) ([44a0e11](https://github.com/Heey-Global/verity/commit/44a0e118227ebc0a92a58dd00271c4f298ba089d))
* **mobile:** let a device pair again from the unlock screen ([#2270](https://github.com/Heey-Global/verity/issues/2270)) ([11463e7](https://github.com/Heey-Global/verity/commit/11463e75d1d24d737edda934dd5b26a325e84cee))
* **mobile:** offer newer server releases after host update failure ([#2286](https://github.com/Heey-Global/verity/issues/2286)) ([d99be22](https://github.com/Heey-Global/verity/commit/d99be22a78f48d08f993eac01cfdbc89814eb150))
* **mobile:** reduce background and diagnostic interaction overhead ([#2248](https://github.com/Heey-Global/verity/issues/2248)) ([f2b16d5](https://github.com/Heey-Global/verity/commit/f2b16d53696712883cc473c1e2d60d1c34b3812e))
* **mobile:** skip detached overview refs during reordering ([#2245](https://github.com/Heey-Global/verity/issues/2245)) ([2f19694](https://github.com/Heey-Global/verity/commit/2f19694316468e3d77a79d45fbdbfe031073402f))
* **mobile:** unify connection diagnostic runs and reports ([#2244](https://github.com/Heey-Global/verity/issues/2244)) ([297399f](https://github.com/Heey-Global/verity/commit/297399fda7512f2642bb44ed5d7afad87dec04da))
* **server:** reduce redundant runner and preview work ([#2243](https://github.com/Heey-Global/verity/issues/2243)) ([bfe65a9](https://github.com/Heey-Global/verity/commit/bfe65a92d80e52dd2596f55b36fabca559323a0c))
* **storage:** share project npm caches and reclaim idle cache data ([#2226](https://github.com/Heey-Global/verity/issues/2226)) ([e8d978a](https://github.com/Heey-Global/verity/commit/e8d978ad9bb317d19fb64faf41681f12db49daed))


### Performance Improvements

* **mobile:** isolate unchanged sidebar session wrappers ([#2259](https://github.com/Heey-Global/verity/issues/2259)) ([8830880](https://github.com/Heey-Global/verity/commit/883088001c85b322c522c234e0dc11a0aa412da7))

## [1.84.0](https://github.com/Heey-Global/verity/compare/mobile-v1.83.0...mobile-v1.84.0) (2026-11-03)


### Features

* **agent:** add scoped context and trusted capabilities ([#2212](https://github.com/Heey-Global/verity/issues/2212)) ([5f5ada5](https://github.com/Heey-Global/verity/commit/5f5ada50b097ab2b3d73413a1d70b54377c62dab))
* **egress:** wire global network protection into server starts ([#2192](https://github.com/Heey-Global/verity/issues/2192)) ([6e7c5e2](https://github.com/Heey-Global/verity/commit/6e7c5e222dcb9d12774fd8375cf33977c2510cd9))
* **knowledge:** add direct project browsing and protect Wiki writes ([#2215](https://github.com/Heey-Global/verity/issues/2215)) ([b9c6a74](https://github.com/Heey-Global/verity/commit/b9c6a74e540b4e94a06b34b6115507eaa56acf5b))
* **mcp:** discover OAuth and complete native/web sign-ins ([#2160](https://github.com/Heey-Global/verity/issues/2160)) ([d23b893](https://github.com/Heey-Global/verity/commit/d23b893d390210052c61477f08efb84c982c65b2))
* **meetings:** join online meetings from watched Google calendars ([#2167](https://github.com/Heey-Global/verity/issues/2167)) ([b0cd9fe](https://github.com/Heey-Global/verity/commit/b0cd9fec970bb1df48cc405a92e79d188b09af1b))
* **qa:** delegate and supervise project assignments ([#2171](https://github.com/Heey-Global/verity/issues/2171)) ([cb7d6d8](https://github.com/Heey-Global/verity/commit/cb7d6d8f310a2b6a89763968ce40d69b51ef89d2))


### Bug Fixes

* **ci:** restore session repairs and analyze recurring failures ([#2168](https://github.com/Heey-Global/verity/issues/2168)) ([0a167fa](https://github.com/Heey-Global/verity/commit/0a167fab989fd33724799c7fd279740ff4ae3385))
* **meetings:** restore calendar selection and reliable web startup ([#2205](https://github.com/Heey-Global/verity/issues/2205)) ([4dac91e](https://github.com/Heey-Global/verity/commit/4dac91e1bf9cd97d8114938add501b7b1e6fb61d))
* **meetings:** show ongoing recordings on other devices ([#2185](https://github.com/Heey-Global/verity/issues/2185)) ([2b7eb75](https://github.com/Heey-Global/verity/commit/2b7eb754d031bc1f0bbe3b4ff50636a0c33e1dd1))
* **mobile:** expose native pre-data read transitions ([#2206](https://github.com/Heey-Global/verity/issues/2206)) ([1a5b444](https://github.com/Heey-Global/verity/commit/1a5b44470ed0e49dec08f69a7b1bbc1586aa52f8))
* **projects:** restore local code workspaces and GitHub disconnect ([#2211](https://github.com/Heey-Global/verity/issues/2211)) ([9acc428](https://github.com/Heey-Global/verity/commit/9acc42872d8f1097cd83a9ecffdeee944e1a3867))


### Performance Improvements

* **mobile:** isolate project group selection updates ([#2169](https://github.com/Heey-Global/verity/issues/2169)) ([3afb866](https://github.com/Heey-Global/verity/commit/3afb866bbc31142885c74c5623e1619acc87c717))
* **server:** reduce polling-driven Docker execs ([#2208](https://github.com/Heey-Global/verity/issues/2208)) ([7e200b1](https://github.com/Heey-Global/verity/commit/7e200b12402c1f4c065e8334c45091607bf4b186))

## [1.83.0](https://github.com/Heey-Global/verity/compare/mobile-v1.82.0...mobile-v1.83.0) (2026-11-01)


### Features

* **assistant:** show open scheduling requests of granted projects ([#2112](https://github.com/Heey-Global/verity/issues/2112)) ([32f0f90](https://github.com/Heey-Global/verity/commit/32f0f9035e756ee072ee71d4121aed050597533f))
* **qa:** support one-time PR repair handoffs ([#2136](https://github.com/Heey-Global/verity/issues/2136)) ([899afe3](https://github.com/Heey-Global/verity/commit/899afe3e82fd7a9215952b861de068c5f263cc06))


### Bug Fixes

* **mobile:** recover device unlock after a failed Face ID read ([#2123](https://github.com/Heey-Global/verity/issues/2123)) ([7de2492](https://github.com/Heey-Global/verity/commit/7de249235af63fcb4560c2ecf026170f9b5c34d4))
* **storage:** preserve idle retention across scans and wait for mutations ([#2120](https://github.com/Heey-Global/verity/issues/2120)) ([dce79e1](https://github.com/Heey-Global/verity/commit/dce79e1b0af2f9a7fc18741a8ab1fc3fc17dadd8))

## [1.82.0](https://github.com/Heey-Global/verity/compare/mobile-v1.81.0...mobile-v1.82.0) (2026-10-31)


### Features

* **mobile:** enable CPU recording in regular OTA staging ([#2098](https://github.com/Heey-Global/verity/issues/2098)) ([f7e41dc](https://github.com/Heey-Global/verity/commit/f7e41dc77015ff0a5e5e95fd89fbde52f21d97a1))
* **scheduling:** guide meeting requests and edit them on the approval card ([#2097](https://github.com/Heey-Global/verity/issues/2097)) ([cb1c086](https://github.com/Heey-Global/verity/commit/cb1c086532208315bab592cf504098875dbd818a))
* **scheduling:** offer meeting times through booking links ([#2080](https://github.com/Heey-Global/verity/issues/2080)) ([b06f9e9](https://github.com/Heey-Global/verity/commit/b06f9e91b7b46c7e107b33ce1f2a33a095d07957))
* **storage:** reclaim idle dependencies and native BuildKit state on demand ([#2094](https://github.com/Heey-Global/verity/issues/2094)) ([fc5a829](https://github.com/Heey-Global/verity/commit/fc5a8293c248a184cf1d6e2cd0320ad7283a2126))


### Bug Fixes

* **deps:** update dependency @modelcontextprotocol/ext-apps to v2.0.4 ([#2100](https://github.com/Heey-Global/verity/issues/2100)) ([e7aeb2d](https://github.com/Heey-Global/verity/commit/e7aeb2d4cb6ef915a84a740d1227a8efe0bdf1dc))
* **mobile:** clear keyboard gap after interrupted opening ([#2086](https://github.com/Heey-Global/verity/issues/2086)) ([9dc532d](https://github.com/Heey-Global/verity/commit/9dc532d78b3d26d94f47cef4713a6a8f67c65120))
* **mobile:** keep iPhone sessions single-pane across rotation ([#2087](https://github.com/Heey-Global/verity/issues/2087)) ([40ab27f](https://github.com/Heey-Global/verity/commit/40ab27f074f073dcf351a7bcc4480bc9c60a0c82))
* **updater:** resume standby failures and explain retry outcomes ([#2093](https://github.com/Heey-Global/verity/issues/2093)) ([257dde1](https://github.com/Heey-Global/verity/commit/257dde1e1d51c52bc90880b603ed187b377d488f))

## [1.81.0](https://github.com/Heey-Global/verity/compare/mobile-v1.80.0...mobile-v1.81.0) (2026-10-30)


### Features

* **assistant:** add the Verity assistant as a Verity Control function ([#2048](https://github.com/Heey-Global/verity/issues/2048)) ([2a1fd31](https://github.com/Heey-Global/verity/commit/2a1fd319d3e0bd3db35a8ac4eb1a93708d878a7b))
* **audit:** add administrator logs for project image operations ([#1977](https://github.com/Heey-Global/verity/issues/1977)) ([3ef0ba7](https://github.com/Heey-Global/verity/commit/3ef0ba792b9ca14728e8df2effac2362c12d9a2a))
* **backup:** add mobile setup and enable provisioned backups ([#2053](https://github.com/Heey-Global/verity/issues/2053)) ([df75b9a](https://github.com/Heey-Global/verity/commit/df75b9aa2a18bc118c5d2429183618db3cbd2a99))
* **logs:** link build diagnostics with audit and system logs ([#2031](https://github.com/Heey-Global/verity/issues/2031)) ([8f3a05e](https://github.com/Heey-Global/verity/commit/8f3a05ea6a93ed4036ce20eae7a34f7156d7a5be))
* **logs:** list individual audit and system events ([#2052](https://github.com/Heey-Global/verity/issues/2052)) ([be666a4](https://github.com/Heey-Global/verity/commit/be666a482aaf6420c1dc9e57a82d30a0217af25e))
* **mcp:** host interactive MCP Apps in web chat ([#2055](https://github.com/Heey-Global/verity/issues/2055)) ([4449b18](https://github.com/Heey-Global/verity/commit/4449b18ab44aa3c56214d5159a717f6f93bda8bd))
* **mobile:** add bounded CPU captures to staging diagnostic builds ([#2061](https://github.com/Heey-Global/verity/issues/2061)) ([87ccde9](https://github.com/Heey-Global/verity/commit/87ccde948a0890ee2b49507f87174ba9cab7765d))
* **mobile:** add selection scheduling diagnostics ([#2023](https://github.com/Heey-Global/verity/issues/2023)) ([86c07c2](https://github.com/Heey-Global/verity/commit/86c07c25975201ecb8ad7aea006240639a337f3b))
* **qa:** add opt-in CI supervision and repair coordination ([#2040](https://github.com/Heey-Global/verity/issues/2040)) ([0ccdfbf](https://github.com/Heey-Global/verity/commit/0ccdfbf17a7723aef3936fc4c0ee4d1fd6859447))
* **server:** derive a meeting result after a live meeting ends ([#1978](https://github.com/Heey-Global/verity/issues/1978)) ([06aa780](https://github.com/Heey-Global/verity/commit/06aa780a57f9b478f70143b1319b7a3d9b667759))


### Bug Fixes

* **backup:** provision backup prerequisites through normal updates ([#2060](https://github.com/Heey-Global/verity/issues/2060)) ([212bd5b](https://github.com/Heey-Global/verity/commit/212bd5bcb93a4a86d886cc8e9104686f0d9c2dc6))
* **mobile:** improve task microphone gestures and docking ([#2034](https://github.com/Heey-Global/verity/issues/2034)) ([b2afa35](https://github.com/Heey-Global/verity/commit/b2afa35b2df8a738cd3e208b78693f1c09a00bcc))
* **mobile:** preserve selection evidence in diagnostic exports ([#2051](https://github.com/Heey-Global/verity/issues/2051)) ([60b8fb9](https://github.com/Heey-Global/verity/commit/60b8fb940a35b703085cb469f2f147a84aa82495))
* **mobile:** steady the iPad meeting column before and during the transcript ([#1972](https://github.com/Heey-Global/verity/issues/1972)) ([b665b63](https://github.com/Heey-Global/verity/commit/b665b636e5a19440ca61e4284582c115c53c8bdf))
* **server:** revalidate execution and provider authority ([#1971](https://github.com/Heey-Global/verity/issues/1971)) ([ceb7048](https://github.com/Heey-Global/verity/commit/ceb7048d36f2d5bb0ee542e45e4d5ceca04ac4dd))
* **settings:** group features and app administration settings ([#2005](https://github.com/Heey-Global/verity/issues/2005)) ([82332ff](https://github.com/Heey-Global/verity/commit/82332ffe4eccf6517fc3777c789e070eba41dcb0))
* **settings:** refine feature order and simplify footer ([#2021](https://github.com/Heey-Global/verity/issues/2021)) ([8fe5dc8](https://github.com/Heey-Global/verity/commit/8fe5dc8e8a9bb5a8f62259ad59550ab2a788dfb3))
* **web:** render inline images and readable code blocks ([#1973](https://github.com/Heey-Global/verity/issues/1973)) ([53e9e16](https://github.com/Heey-Global/verity/commit/53e9e165b648dba575b2a3f6ed8d9e54a3b460f2))

## [1.80.0](https://github.com/Heey-Global/verity/compare/mobile-v1.79.0...mobile-v1.80.0) (2026-10-27)


### Features

* **documents:** publish session documents automatically without Git ([#1841](https://github.com/Heey-Global/verity/issues/1841)) ([3f99d75](https://github.com/Heey-Global/verity/commit/3f99d75647ab06e319d122058a170773f965d693))
* **watch:** project shortcuts, last-project fallback and a calmer home screen ([#1968](https://github.com/Heey-Global/verity/issues/1968)) ([669b4fb](https://github.com/Heey-Global/verity/commit/669b4fb19e5cde0d80a2cb5a5d3967a2ca55b658))


### Bug Fixes

* **merge:** respect credential permissions and prevent unsafe repair turns ([#1900](https://github.com/Heey-Global/verity/issues/1900)) ([d11ae75](https://github.com/Heey-Global/verity/commit/d11ae754228e2bfc4bd47c908e9aa0e22f22227e))
* **mobile:** defer auxiliary session catalog requests ([#1913](https://github.com/Heey-Global/verity/issues/1913)) ([be4c235](https://github.com/Heey-Global/verity/commit/be4c235d21bd438b1db0d5cd8f2349fc097bfa54))
* **mobile:** frame Google account choices as tappable rows ([#1911](https://github.com/Heey-Global/verity/issues/1911)) ([1823178](https://github.com/Heey-Global/verity/commit/18231780049446e08286094c9aa7837e236b0e29))
* **mobile:** invalidate Google actions when leaving a chat ([#1916](https://github.com/Heey-Global/verity/issues/1916)) ([4711bdf](https://github.com/Heey-Global/verity/commit/4711bdffa83af7bfa02e155cb01b09c68f916213))
* **mobile:** preserve text field focus when showing focus shadow ([#1914](https://github.com/Heey-Global/verity/issues/1914)) ([8d1ea99](https://github.com/Heey-Global/verity/commit/8d1ea994b6eb43f1d52bf6d7e994ec9214f458d5))
* **mobile:** recover project loading after transient failures ([#1958](https://github.com/Heey-Global/verity/issues/1958)) ([c0c454f](https://github.com/Heey-Global/verity/commit/c0c454ff9a3cbf80fa55e4af772a01f284c2456c))
* **mobile:** restore connection provider icons and consistent statuses ([#1915](https://github.com/Heey-Global/verity/issues/1915)) ([767b852](https://github.com/Heey-Global/verity/commit/767b85289b1c4ff60c208383b8faf5bee5822c6c))
* **mobile:** restrict scroll reports to diagnostic recording ([#1908](https://github.com/Heey-Global/verity/issues/1908)) ([1b43130](https://github.com/Heey-Global/verity/commit/1b43130cdf9d69e932a90624fd0ecb0a76340502))
* **mobile:** start interactive native reads on a dedicated queue ([#1960](https://github.com/Heey-Global/verity/issues/1960)) ([8106af1](https://github.com/Heey-Global/verity/commit/8106af1e3df1db2d6e3fc78cc64d9ea133abf0e0))
* **vulnerabilities:** group findings and overview counts by package ([#1929](https://github.com/Heey-Global/verity/issues/1929)) ([d1fb6b4](https://github.com/Heey-Global/verity/commit/d1fb6b49accd6b727aad557651a38613ce86c557))
* **web:** restore attachments and inverted transcript layout ([#1963](https://github.com/Heey-Global/verity/issues/1963)) ([f36f14b](https://github.com/Heey-Global/verity/commit/f36f14b87d541318534a69ff88f5e17ef3ee32fd))

## [1.79.0](https://github.com/Heey-Global/verity/compare/mobile-v1.78.0...mobile-v1.79.0) (2026-10-25)


### Bug Fixes

* **mobile:** draw the Verity V as a vector in the Watch complication ([#1895](https://github.com/Heey-Global/verity/issues/1895)) ([3d2dac5](https://github.com/Heey-Global/verity/commit/3d2dac55cb8c52bdfe122a0f4ca57a3c474ad312))
* **mobile:** reduce Google account picker to the account choice ([#1897](https://github.com/Heey-Global/verity/issues/1897)) ([3ca3708](https://github.com/Heey-Global/verity/commit/3ca3708d0bae5a5c8eff8821517bb3f2a6260c8b))
* **remote-control:** accept unchanged readiness revisions ([#1896](https://github.com/Heey-Global/verity/issues/1896)) ([84ab4d0](https://github.com/Heey-Global/verity/commit/84ab4d096103f7476ddcbfee07bf7214b9d73453))

## [1.78.0](https://github.com/Heey-Global/verity/compare/mobile-v1.77.0...mobile-v1.78.0) (2026-10-24)


### Features

* **diagnostics:** add selected recording admission and bounded attempt ([#1831](https://github.com/Heey-Global/verity/issues/1831)) ([0f29617](https://github.com/Heey-Global/verity/commit/0f29617d2659eacc68f36dd30df86b70cd8772fb))
* **mobile:** attribute auxiliary requests and native invocation timing ([#1871](https://github.com/Heey-Global/verity/issues/1871)) ([d636f3c](https://github.com/Heey-Global/verity/commit/d636f3cec564d343337db3d720dc79caa3e7ba76))
* **mobile:** calmer update progress and channel settings in the header ([#1823](https://github.com/Heey-Global/verity/issues/1823)) ([fd3529d](https://github.com/Heey-Global/verity/commit/fd3529dd1db2c50903589af9df6124e97234d187))
* **mobile:** expose bounded selected connection test ([#1840](https://github.com/Heey-Global/verity/issues/1840)) ([46a2709](https://github.com/Heey-Global/verity/commit/46a270964e222c5f49e92adefe4e6e7ee4e6ef6a))
* **mobile:** give Verity a dedicated iPad meeting pane ([#1878](https://github.com/Heey-Global/verity/issues/1878)) ([3f20e91](https://github.com/Heey-Global/verity/commit/3f20e91d3c6178c5dd0cc939f9490bd235783e8e))
* **mobile:** offer fixing main-branch vulnerabilities as a starter card ([#1886](https://github.com/Heey-Global/verity/issues/1886)) ([55d229a](https://github.com/Heey-Global/verity/commit/55d229a2a24e79c220c7db64070d696158d2e0f4))
* **mobile:** prototype Apple Watch quick capture with iPhone transcription ([#1387](https://github.com/Heey-Global/verity/issues/1387)) ([0f06d68](https://github.com/Heey-Global/verity/commit/0f06d68fc72a4826ba10261b33f8f3a6a7e5918a))
* **security:** expose scoped vulnerability scans to agents ([#1854](https://github.com/Heey-Global/verity/issues/1854)) ([6e789f9](https://github.com/Heey-Global/verity/commit/6e789f95e655d1bb77104b38cb2096208c00cdcb))
* **security:** improve vulnerability indicators and scan lifecycle ([#1828](https://github.com/Heey-Global/verity/issues/1828)) ([079ec9f](https://github.com/Heey-Global/verity/commit/079ec9f7258b44b7c938f577e602e79643e4f62e))
* **security:** integrate scan UI and harden release handoff ([#1824](https://github.com/Heey-Global/verity/issues/1824)) ([b7870c1](https://github.com/Heey-Global/verity/commit/b7870c1a4fa840e3736e8c6e49f669f628e03474))


### Bug Fixes

* **forgejo:** isolate session credentials and authenticate worktree fetches ([#1839](https://github.com/Heey-Global/verity/issues/1839)) ([f29de54](https://github.com/Heey-Global/verity/commit/f29de54691ca4a59ba881341727856a6bf00e5e2))
* **mobile:** compact meters and session rows in narrow split views ([#1827](https://github.com/Heey-Global/verity/issues/1827)) ([c65b476](https://github.com/Heey-Global/verity/commit/c65b476c8050905282e9450dbd280a3c47919cdc))
* **mobile:** expose local connection test failure receipts ([#1860](https://github.com/Heey-Global/verity/issues/1860)) ([8d6cbe2](https://github.com/Heey-Global/verity/commit/8d6cbe24d871efa7250bab6518d10a0344b2b272))
* **mobile:** preserve recording arming after admission completes ([#1865](https://github.com/Heey-Global/verity/issues/1865)) ([d2d9814](https://github.com/Heey-Global/verity/commit/d2d98140930e4b48cc3b1f733720953bcc2529b4))
* **security:** classify and group vulnerability scan findings ([#1870](https://github.com/Heey-Global/verity/issues/1870)) ([d55f2bf](https://github.com/Heey-Global/verity/commit/d55f2bfb3d7f189dbf7f83d82efdcae50c3e0b9b))

## [1.77.0](https://github.com/Heey-Global/verity/compare/mobile-v1.76.0...mobile-v1.77.0) (2026-10-23)


### Features

* **forgejo:** integrate connections and mobile repository workflows ([#1805](https://github.com/Heey-Global/verity/issues/1805)) ([5ebd077](https://github.com/Heey-Global/verity/commit/5ebd0778c995deb3be62dc424b7e980381fa6886))
* **mobile:** let the update banner be dismissed until the next version ([#1807](https://github.com/Heey-Global/verity/issues/1807)) ([2b33ccd](https://github.com/Heey-Global/verity/commit/2b33ccda610b3849379025979990e0e39480f6dd))
* **mobile:** show app updates next to server updates ([#1806](https://github.com/Heey-Global/verity/issues/1806)) ([ea7fdf0](https://github.com/Heey-Global/verity/commit/ea7fdf07d401298c1801c2eb25f5ac237741bea2))
* **security:** scan session changes and surface vulnerability diffs ([#1819](https://github.com/Heey-Global/verity/issues/1819)) ([6275bce](https://github.com/Heey-Global/verity/commit/6275bce4878566b2816e7f3a2b63bc5bf5dab32a))


### Bug Fixes

* **mobile:** adapt split view to narrower iPad windows ([#1811](https://github.com/Heey-Global/verity/issues/1811)) ([eee498d](https://github.com/Heey-Global/verity/commit/eee498d2545b6c4a45c33bc810a8395656f78386))
* **mobile:** highlight the entire pull request bar on press ([#1812](https://github.com/Heey-Global/verity/issues/1812)) ([ec5e1b9](https://github.com/Heey-Global/verity/commit/ec5e1b95e94e0cf6daa4e6bb3c52245110106fda))
* **mobile:** show up to date on the installed row and drop the generation counter ([#1804](https://github.com/Heey-Global/verity/issues/1804)) ([19e5a33](https://github.com/Heey-Global/verity/commit/19e5a33dbb661aeb85bc08fcd45ebe5b6e16c366))

## [1.76.0](https://github.com/Heey-Global/verity/compare/mobile-v1.75.0...mobile-v1.76.0) (2026-10-22)


### Features

* **updates:** recover stuck updates from the app ([#1768](https://github.com/Heey-Global/verity/issues/1768)) ([699be3a](https://github.com/Heey-Global/verity/commit/699be3ad1a7d2e013989441f574de1b3390752af))


### Bug Fixes

* **mobile:** build the new-meeting screen from the design system ([#1763](https://github.com/Heey-Global/verity/issues/1763)) ([3b79f18](https://github.com/Heey-Global/verity/commit/3b79f185c793a68436733dffb80568ec9eb6079c))
* **runtime:** update Node to security release 26.12.1 ([#1789](https://github.com/Heey-Global/verity/issues/1789)) ([dd20beb](https://github.com/Heey-Global/verity/commit/dd20beb29dfcf295c971e3babccf74b940d39141))

## [1.75.0](https://github.com/Heey-Global/verity/compare/mobile-v1.74.0...mobile-v1.75.0) (2026-10-21)


### Features

* **mobile:** show missing GitHub permissions as an action card and indicator ([#1755](https://github.com/Heey-Global/verity/issues/1755)) ([97063c8](https://github.com/Heey-Global/verity/commit/97063c8ee6c69f00b01237dd41bc95422d69df85))
* **website:** open the homepage with the three promises behind the headline ([#1694](https://github.com/Heey-Global/verity/issues/1694)) ([6425fd8](https://github.com/Heey-Global/verity/commit/6425fd8248da152e4d015497065e5ce229649e79))


### Bug Fixes

* **github:** explain and recover missing commit-status permissions ([#1737](https://github.com/Heey-Global/verity/issues/1737)) ([2a2b781](https://github.com/Heey-Global/verity/commit/2a2b7813df93f27a68b92123b3399fe9492545d9))
* **mobile:** bound session history loading and expose recovery ([#1713](https://github.com/Heey-Global/verity/issues/1713)) ([023feee](https://github.com/Heey-Global/verity/commit/023feee98ea28d75ba78d6ea292717714f8e34a3))
* **mobile:** keep the web app alive on plain-http origins without randomUUID ([#1705](https://github.com/Heey-Global/verity/issues/1705)) ([974b52b](https://github.com/Heey-Global/verity/commit/974b52bc3898ba30d8f4125650bde9fc4bbd055d))
* **mobile:** remove session settings header menu ([#1714](https://github.com/Heey-Global/verity/issues/1714)) ([8cd1166](https://github.com/Heey-Global/verity/commit/8cd116602dee1804cb8ed61faf513e3193e9ebf0))
* **mobile:** remove the load earlier history button ([#1735](https://github.com/Heey-Global/verity/issues/1735)) ([18836c5](https://github.com/Heey-Global/verity/commit/18836c5860631eb2d8fc3b460b1593e2c25aecdc))

## [1.74.0](https://github.com/Heey-Global/verity/compare/mobile-v1.73.0...mobile-v1.74.0) (2026-10-17)


### Features

* **mobile:** add the Caption type style and empty the design-system debt ([#1687](https://github.com/Heey-Global/verity/issues/1687)) ([774ad81](https://github.com/Heey-Global/verity/commit/774ad81692e014619ebe4f2d28bfe321edadcfb6))


### Bug Fixes

* **mobile:** draw usage meters grey, white and red ([#1690](https://github.com/Heey-Global/verity/issues/1690)) ([e4290e7](https://github.com/Heey-Global/verity/commit/e4290e7a1d4bb4ad6208f243d9d208936fc7656d))
* **mobile:** prevent late attachment from reviving stopped tunnel ([#1689](https://github.com/Heey-Global/verity/issues/1689)) ([13b1b13](https://github.com/Heey-Global/verity/commit/13b1b1328016fee67ea292d959aea431037fb8c2))
* **mobile:** use the shared buttons in meeting answer cards ([#1693](https://github.com/Heey-Global/verity/issues/1693)) ([5b35dfb](https://github.com/Heey-Global/verity/commit/5b35dfb3a8901b0ba9239b1826c501d594492c65))

## [1.73.0](https://github.com/Heey-Global/verity/compare/mobile-v1.72.0...mobile-v1.73.0) (2026-10-17)


### Features

* **diagnostics:** verify versioned socket evidence exports ([#1634](https://github.com/Heey-Global/verity/issues/1634)) ([77d5f7a](https://github.com/Heey-Global/verity/commit/77d5f7a04aaede29450da93b9a9ed4b14c3ef109))
* **gmail:** attach workspace files to agent drafts ([#1678](https://github.com/Heey-Global/verity/issues/1678)) ([867af92](https://github.com/Heey-Global/verity/commit/867af92a3cf490c32eb273043d9383115f80f896))
* **google:** connect Google accounts with a single consent ([08fa71a](https://github.com/Heey-Global/verity/commit/08fa71af688e53fce828bd0477b86230e29f8f0e))
* **google:** support multiple accounts across Workspace ([#1654](https://github.com/Heey-Global/verity/issues/1654)) ([064049f](https://github.com/Heey-Global/verity/commit/064049f0353b04d87565deb41b3558b4b0772b1a))
* **website:** render product images from the app and rebuild the homepage ([#1657](https://github.com/Heey-Global/verity/issues/1657)) ([79eac56](https://github.com/Heey-Global/verity/commit/79eac56417ef70c019c71a18f401f5e1666b9c23))


### Bug Fixes

* **diagnostics:** capture selected sessions with fresh readiness ([#1639](https://github.com/Heey-Global/verity/issues/1639)) ([40e9194](https://github.com/Heey-Global/verity/commit/40e9194ff92ceecc7ff94e030fe60387eb1aa777))
* **mobile:** preserve recording preparation failures and partial exports ([#1663](https://github.com/Heey-Global/verity/issues/1663)) ([f5f63d0](https://github.com/Heey-Global/verity/commit/f5f63d057b1e619546ea694b2aeeea32196ee523))

## [1.72.0](https://github.com/Heey-Global/verity/compare/mobile-v1.71.0...mobile-v1.72.0) (2026-10-14)


### Bug Fixes

* **mobile:** isolate tunnel sends and recover stalled attachments ([#1628](https://github.com/Heey-Global/verity/issues/1628)) ([b842ca6](https://github.com/Heey-Global/verity/commit/b842ca6552ce5d9060452a53eaf75fae23df7549))

## [1.71.0](https://github.com/Heey-Global/verity/compare/mobile-v1.70.0...mobile-v1.71.0) (2026-10-13)


### Features

* **matrix:** add approval-gated session messaging ([#1604](https://github.com/Heey-Global/verity/issues/1604)) ([ab7f59e](https://github.com/Heey-Global/verity/commit/ab7f59edfd3d401a2f9176913df5b40826338fdf))


### Bug Fixes

* **mobile:** bound overview preview work across navigation ([#1610](https://github.com/Heey-Global/verity/issues/1610)) ([477a777](https://github.com/Heey-Global/verity/commit/477a777bb8e68fe66f414d0dc138eab906c0ff3b))
* **mobile:** compact settings rows and keep long statuses from crowding titles ([#1613](https://github.com/Heey-Global/verity/issues/1613)) ([29b3460](https://github.com/Heey-Global/verity/commit/29b34602c6135e653126d9f011a4124eab2311a0))
* **mobile:** summarize agent failures instead of rendering raw stderr ([#1612](https://github.com/Heey-Global/verity/issues/1612)) ([d98b690](https://github.com/Heey-Global/verity/commit/d98b6900d85e6a19ca4831af7afb742b4b14b9a6))

## [1.70.0](https://github.com/Heey-Global/verity/compare/mobile-v1.69.0...mobile-v1.70.0) (2026-10-13)


### Features

* **mobile:** color the icons of tappable rows ([#1594](https://github.com/Heey-Global/verity/issues/1594)) ([df08d16](https://github.com/Heey-Global/verity/commit/df08d1670c61e2a4300dfc0102b6a9eaa1cae721))
* **mobile:** include runtime responsiveness in diagnostic exports ([#1601](https://github.com/Heey-Global/verity/issues/1601)) ([3c3eb4a](https://github.com/Heey-Global/verity/commit/3c3eb4a4286601549d7af3707003c15662de8db8))


### Bug Fixes

* **mobile:** adopt upstream Unistyles OTA reload protection ([#1587](https://github.com/Heey-Global/verity/issues/1587)) ([9b31f85](https://github.com/Heey-Global/verity/commit/9b31f85ec4b992ca0bca31b06dc0a95ef74eb61d))
* **mobile:** preserve safe staging probe failure receipts ([#1603](https://github.com/Heey-Global/verity/issues/1603)) ([ad6454f](https://github.com/Heey-Global/verity/commit/ad6454f469539f93d8205a27febc3f108a8dab08))
* **mobile:** reconcile chat keyboard visibility and spacing ([#1602](https://github.com/Heey-Global/verity/issues/1602)) ([88d8994](https://github.com/Heey-Global/verity/commit/88d899423c7a14ee9fe4e2edaaedd471618ea689))
* **web:** align transcript wheel scrolling with project sidebar ([#1588](https://github.com/Heey-Global/verity/issues/1588)) ([70b161d](https://github.com/Heey-Global/verity/commit/70b161d28d2b23f87e99cae37f5fdcf1f146d206))
* **web:** read chat file attachments with browser APIs ([#1591](https://github.com/Heey-Global/verity/issues/1591)) ([5b098e7](https://github.com/Heey-Global/verity/commit/5b098e74b974b1f1ea819c33b718983eb968bad2))
* **web:** support CSS-variable theme colors in tint() ([#1582](https://github.com/Heey-Global/verity/issues/1582)) ([f4a67a5](https://github.com/Heey-Global/verity/commit/f4a67a5a0381175b1771c6a79f907976cabd3202))

## [1.69.0](https://github.com/Heey-Global/verity/compare/mobile-v1.68.0...mobile-v1.69.0) (2026-10-13)


### Features

* **diagnostics:** coordinate App, Core and Uplink recording ([#1546](https://github.com/Heey-Global/verity/issues/1546)) ([fb53784](https://github.com/Heey-Global/verity/commit/fb53784db2be914f711058205f32bdd36c5311d0))
* **preview:** inject alias-bound secrets into managed servers ([#1565](https://github.com/Heey-Global/verity/issues/1565)) ([ca26935](https://github.com/Heey-Global/verity/commit/ca269359a1adbdc341fc3a7e5518861d0f636ddb))


### Bug Fixes

* **mobile:** restore red attention colors ([#1554](https://github.com/Heey-Global/verity/issues/1554)) ([ecd42c3](https://github.com/Heey-Global/verity/commit/ecd42c36a75b37ef7b67bd25a212675788f984c7))
* **remote:** align frame validation and add native integration harness ([#1566](https://github.com/Heey-Global/verity/issues/1566)) ([594c288](https://github.com/Heey-Global/verity/commit/594c28892fa54a80c17f502a743ce5bbbaffacbf))


### Performance Improvements

* **mobile:** reduce session startup and sidebar render work ([#1559](https://github.com/Heey-Global/verity/issues/1559)) ([83f83e5](https://github.com/Heey-Global/verity/commit/83f83e564fdd2558ad7f1c2e2c01a8e0031a4c32))

## [1.68.0](https://github.com/Heey-Global/verity/compare/mobile-v1.67.0...mobile-v1.68.0) (2026-10-12)


### Features

* **mobile:** add the design-system building blocks ([#1542](https://github.com/Heey-Global/verity/issues/1542)) ([4afbb49](https://github.com/Heey-Global/verity/commit/4afbb49b81ed4bca6d10fc2ed72cf85323ac6592))
* **mobile:** adopt the design-system palette ([#1535](https://github.com/Heey-Global/verity/issues/1535)) ([7bc0fe5](https://github.com/Heey-Global/verity/commit/7bc0fe5844eb6d02a68fda0c5335ccc23c82e226))
* **mobile:** set type in Inter with the design-system type styles ([#1536](https://github.com/Heey-Global/verity/issues/1536)) ([5b00966](https://github.com/Heey-Global/verity/commit/5b00966a6355c5095574da021cf38795136f9e7c))


### Bug Fixes

* **diagnostics:** simplify recording controls and retain offline evidence ([#1544](https://github.com/Heey-Global/verity/issues/1544)) ([c10c90e](https://github.com/Heey-Global/verity/commit/c10c90eef54fdd30e3c7f82a5455622a6514a02b))
* **mobile:** avoid direct request scheduling waits ([#1541](https://github.com/Heey-Global/verity/issues/1541)) ([7c25425](https://github.com/Heey-Global/verity/commit/7c25425aa2bde8249fe023b4a64c6b309672182b))

## [1.67.0](https://github.com/Heey-Global/verity/compare/mobile-v1.66.0...mobile-v1.67.0) (2026-10-11)


### Features

* **diagnostics:** activate bounded Core recording from paired app ([#1526](https://github.com/Heey-Global/verity/issues/1526)) ([4549449](https://github.com/Heey-Global/verity/commit/454944926224eaada810012559f69965239e159e))
* **mobile:** add opt-in overview gesture diagnostics ([#1525](https://github.com/Heey-Global/verity/issues/1525)) ([6f64d2b](https://github.com/Heey-Global/verity/commit/6f64d2b2dfd311bfeef71df82842bb4691531a9b))
* **mobile:** export Remote Control CI test inputs ([#1507](https://github.com/Heey-Global/verity/issues/1507)) ([58adde4](https://github.com/Heey-Global/verity/commit/58adde41ba272710c588638e68ce43f0ba7bd656))
* **tasks:** streamline spoken capture and scope agent tasks to sessions ([#1472](https://github.com/Heey-Global/verity/issues/1472)) ([5b430ac](https://github.com/Heey-Global/verity/commit/5b430ac30ced9d7f2cf28f2c283a8c81cc7495f0))


### Bug Fixes

* **mobile:** avoid white screen during OTA reload ([#1473](https://github.com/Heey-Global/verity/issues/1473)) ([eb28e19](https://github.com/Heey-Global/verity/commit/eb28e19b8ca335fdcd12dfe363bb273b5c886390))
* **mobile:** correct session keyboard visibility and overlap ([#1495](https://github.com/Heey-Global/verity/issues/1495)) ([7a22ff0](https://github.com/Heey-Global/verity/commit/7a22ff079eede32b186fcd5cfb0aa403fb80c71c))
* **mobile:** correlate touch diagnostics and expose route waits ([#1496](https://github.com/Heey-Global/verity/issues/1496)) ([9868bd8](https://github.com/Heey-Global/verity/commit/9868bd8c57e915dc5e0b637ed628dfe02e54fe74))
* **mobile:** isolate chat rendering from unrelated interaction updates ([#1478](https://github.com/Heey-Global/verity/issues/1478)) ([da99368](https://github.com/Heey-Global/verity/commit/da9936804014ece4299a9012cf2013ace11634bd))
* **mobile:** prevent session keyboard padding from being overwritten ([#1514](https://github.com/Heey-Global/verity/issues/1514)) ([63d7485](https://github.com/Heey-Global/verity/commit/63d74851974e7d4e319c464002b0d85465ec0ba0))
* **uplink:** connect only while effective features need access ([#1519](https://github.com/Heey-Global/verity/issues/1519)) ([e868d76](https://github.com/Heey-Global/verity/commit/e868d766c3d66e8042a39ef8fa0ae48493556f60))


### Performance Improvements

* **mobile:** coordinate activity and preview refreshes ([#1482](https://github.com/Heey-Global/verity/issues/1482)) ([33467d6](https://github.com/Heey-Global/verity/commit/33467d67d4aa14e9de0444fffe7513c0b2f4ec38))
* **mobile:** retain unchanged overview row snapshots ([#1481](https://github.com/Heey-Global/verity/issues/1481)) ([bea26a2](https://github.com/Heey-Global/verity/commit/bea26a2fddacfec1d295bb3c94c5cba93bdf7776))
* **mobile:** share task capture and overview context ([#1483](https://github.com/Heey-Global/verity/issues/1483)) ([c2f5247](https://github.com/Heey-Global/verity/commit/c2f524752dad8702a271d8ae0f2030f81b7b74ef))

## [1.66.0](https://github.com/Heey-Global/verity/compare/mobile-v1.65.0...mobile-v1.66.0) (2026-10-10)


### Features

* **meetings:** classify questions and unify research cards ([#1436](https://github.com/Heey-Global/verity/issues/1436)) ([0661e06](https://github.com/Heey-Global/verity/commit/0661e06659c6225abd3ad69f851ec0a84952c117))
* **mobile:** refresh meeting screens and saved cards ([#1467](https://github.com/Heey-Global/verity/issues/1467)) ([c4d92f1](https://github.com/Heey-Global/verity/commit/c4d92f1370cee350d6ce81a6c4874802fa21c917))
* **onboarding:** add first-use hints and welcome tour replay ([#1464](https://github.com/Heey-Global/verity/issues/1464)) ([5251304](https://github.com/Heey-Global/verity/commit/525130482f58c8b210796fe74f0b0443d4bed118))
* **onboarding:** starter project and welcome session for new installations ([#1431](https://github.com/Heey-Global/verity/issues/1431)) ([b4da113](https://github.com/Heey-Global/verity/commit/b4da113047d92d2d660a45a3903a642491ff2793))
* **premium:** add feature switches and dedicated settings flows ([#1461](https://github.com/Heey-Global/verity/issues/1461)) ([6070c6f](https://github.com/Heey-Global/verity/commit/6070c6f9dd1946a7c8969d906650e5a3290894df))
* **sandbox:** offer project dependency release delays ([#1443](https://github.com/Heey-Global/verity/issues/1443)) ([7a5a8ee](https://github.com/Heey-Global/verity/commit/7a5a8ee29459a2421c022815fc9cca848054e7ba))


### Bug Fixes

* **mobile:** distinguish connection recording export failures ([#1446](https://github.com/Heey-Global/verity/issues/1446)) ([df98937](https://github.com/Heey-Global/verity/commit/df98937c01e522a0ef65e030e4955bd25fc25ed2))
* **mobile:** prioritize session reads over background requests ([#1456](https://github.com/Heey-Global/verity/issues/1456)) ([0048b27](https://github.com/Heey-Global/verity/commit/0048b27167ee89a19d1b7ed8f7ae4b242ff10cea))
* **mobile:** record connection tests from a fresh tunnel ([#1449](https://github.com/Heey-Global/verity/issues/1449)) ([1d97933](https://github.com/Heey-Global/verity/commit/1d9793383956bfc339d478fff901084d661a4a40))
* **mobile:** skip remote routing without enabled descriptor ([#1454](https://github.com/Heey-Global/verity/issues/1454)) ([a4c9e46](https://github.com/Heey-Global/verity/commit/a4c9e46de65b8431738606870b336f95e57f459d))

## [1.65.0](https://github.com/Heey-Global/verity/compare/mobile-v1.64.0...mobile-v1.65.0) (2026-10-09)


### Features

* **diagnostics:** correlate session switch transport phases ([#1444](https://github.com/Heey-Global/verity/issues/1444)) ([063bed3](https://github.com/Heey-Global/verity/commit/063bed3d9a2efeefb520852488ae74c32d1d82ab))


### Bug Fixes

* **mobile:** preserve session switch readiness diagnostics ([#1438](https://github.com/Heey-Global/verity/issues/1438)) ([396c63f](https://github.com/Heey-Global/verity/commit/396c63fb7b72e5914dc25a0fde88ce4fc9a71815))

## [1.64.0](https://github.com/Heey-Global/verity/compare/mobile-v1.63.0...mobile-v1.64.0) (2026-10-09)


### Features

* **mobile:** correlate session switch stalls with client activity ([#1430](https://github.com/Heey-Global/verity/issues/1430)) ([d0894cf](https://github.com/Heey-Global/verity/commit/d0894cfbf54983c6298f00d8ae2e3366ce5ca20e))
* **session-links:** allow linking control sessions ([#1434](https://github.com/Heey-Global/verity/issues/1434)) ([4941d84](https://github.com/Heey-Global/verity/commit/4941d84fd198a31025b9740134228ebd5ceff83c))


### Bug Fixes

* **mobile:** prepare dictation before microphone activation ([#1423](https://github.com/Heey-Global/verity/issues/1423)) ([b658103](https://github.com/Heey-Global/verity/commit/b658103bdd29505c28cedf76b2ea9b8e3ee273b6))
* **mobile:** retain stream diagnostics in connection exports ([#1433](https://github.com/Heey-Global/verity/issues/1433)) ([6d2b9ed](https://github.com/Heey-Global/verity/commit/6d2b9ed8bd7a17f956b49c9cb6ffdad859b2102d))
* **mobile:** skip unmounted issue refs during gesture hit testing ([#1424](https://github.com/Heey-Global/verity/issues/1424)) ([3607faa](https://github.com/Heey-Global/verity/commit/3607faa1dbf868cd1ce0a1ef2f368356cc14a680))

## [1.63.0](https://github.com/Heey-Global/verity/compare/mobile-v1.62.0...mobile-v1.63.0) (2026-10-09)


### Features

* **mobile:** add bounded DATA lifecycle recordings ([#1408](https://github.com/Heey-Global/verity/issues/1408)) ([ae8fcc2](https://github.com/Heey-Global/verity/commit/ae8fcc2a090e7d12554f4aaabb4bfff87a2e3db4))
* **mobile:** measure bounded session switch thread stalls ([#1418](https://github.com/Heey-Global/verity/issues/1418)) ([e49f7fc](https://github.com/Heey-Global/verity/commit/e49f7fc723ced50f754544e34235379acf900fff))
* **mobile:** open verity:// app links from chat messages ([#1410](https://github.com/Heey-Global/verity/issues/1410)) ([7ddc100](https://github.com/Heey-Global/verity/commit/7ddc100a737d7f1d0cc748ce92013e87b492dfdc))


### Bug Fixes

* **mobile:** allow session dragging from free row space ([#1416](https://github.com/Heey-Global/verity/issues/1416)) ([e190f9f](https://github.com/Heey-Global/verity/commit/e190f9f0e64f6ff469eca3218ab130be8948e123))
* **mobile:** attribute live meeting speakers per word and suggest names from introductions ([#1395](https://github.com/Heey-Global/verity/issues/1395)) ([3593a03](https://github.com/Heey-Global/verity/commit/3593a0391c1703b441cba3da60aacddb475f7d67))
* **mobile:** defer initial history paging and measure render work ([#1397](https://github.com/Heey-Global/verity/issues/1397)) ([205ec2b](https://github.com/Heey-Global/verity/commit/205ec2b71d24960e7e371b5d6e8e4ec1315500a3))
* **mobile:** open a new session after project setup ([#1414](https://github.com/Heey-Global/verity/issues/1414)) ([7019ffb](https://github.com/Heey-Global/verity/commit/7019ffb6041207bc3252a05b4fdb84c20bfa116c))
* **mobile:** simplify PR waiting button and slow its indicator ([#1399](https://github.com/Heey-Global/verity/issues/1399)) ([458b29a](https://github.com/Heey-Global/verity/commit/458b29aa5ab06b375d2c33d7a410f1a7b51c9788))
* **mobile:** stop passing null as a whole style prop ([#1419](https://github.com/Heey-Global/verity/issues/1419)) ([e60b6f4](https://github.com/Heey-Global/verity/commit/e60b6f4e5a077bf25e43d2004d7a8c260401c6fc))
* **mobile:** use Control voice shortcuts and cancel task capture ([#1396](https://github.com/Heey-Global/verity/issues/1396)) ([dd98c5b](https://github.com/Heey-Global/verity/commit/dd98c5b4e36a1138198f06a2ea4f029d5bae0411))

## [1.62.0](https://github.com/Heey-Global/verity/compare/mobile-v1.61.0...mobile-v1.62.0) (2026-10-09)


### Features

* **mobile:** use SpeechTranscriber with local vocabulary correction ([#1393](https://github.com/Heey-Global/verity/issues/1393)) ([e28551c](https://github.com/Heey-Global/verity/commit/e28551cf683597cf363104cf542f2e3f5d25433e))


### Bug Fixes

* **mobile:** keep pairing link failures from crashing and match the devices design ([#1391](https://github.com/Heey-Global/verity/issues/1391)) ([50abcee](https://github.com/Heey-Global/verity/commit/50abcee3ab75f1427d8e2e2c370607bb4e3146ba))

## [1.61.0](https://github.com/Heey-Global/verity/compare/mobile-v1.60.0...mobile-v1.61.0) (2026-10-08)


### Features

* **mobile:** add bounded interaction timing diagnostics ([#1365](https://github.com/Heey-Global/verity/issues/1365)) ([c8e0135](https://github.com/Heey-Global/verity/commit/c8e01355f1aebf5d0388ae85d253decf8709cb53))


### Bug Fixes

* **mobile:** backport safe Expo query serialization ([#1388](https://github.com/Heey-Global/verity/issues/1388)) ([b1de937](https://github.com/Heey-Global/verity/commit/b1de937f738f91dd4e88e9d91f3c53ca19beeb0f))
* **mobile:** distinguish waiting, mergeable and blocked PR states ([#1382](https://github.com/Heey-Global/verity/issues/1382)) ([12bfacb](https://github.com/Heey-Global/verity/commit/12bfacb591825e8d248bf7afcada7b6b45f9324f))
* **mobile:** keep task dictation active until save ([#1366](https://github.com/Heey-Global/verity/issues/1366)) ([db031c9](https://github.com/Heey-Global/verity/commit/db031c94c58a7b9e036fef58fd19ec0d10a3d165))
* **mobile:** order quick capture projects by the operator's own captures ([#1380](https://github.com/Heey-Global/verity/issues/1380)) ([87ea19c](https://github.com/Heey-Global/verity/commit/87ea19cf358c92dd3ba8cd34c6d67a33d972b02a))
* **mobile:** reduce session selection and history publication delays ([#1384](https://github.com/Heey-Global/verity/issues/1384)) ([a900c2a](https://github.com/Heey-Global/verity/commit/a900c2a55882ebb0b643142293d9aed769c64700))
* **mobile:** save agent settings without shifting the screen ([#1372](https://github.com/Heey-Global/verity/issues/1372)) ([2ffddcc](https://github.com/Heey-Global/verity/commit/2ffddccad44e7aadcb8d7fb10601c055e0d06816))
* **mobile:** show feedback while starting task sessions ([#1369](https://github.com/Heey-Global/verity/issues/1369)) ([c7a148f](https://github.com/Heey-Global/verity/commit/c7a148f2c7a2776c23935d181bc3885f345547b8))
* **mobile:** use Command shortcuts for voice capture ([#1367](https://github.com/Heey-Global/verity/issues/1367)) ([e730119](https://github.com/Heey-Global/verity/commit/e730119b091c4822dd883df2b491ae989dd9d17c))
* **mobile:** use silver for linked session markers ([#1381](https://github.com/Heey-Global/verity/issues/1381)) ([947a4f5](https://github.com/Heey-Global/verity/commit/947a4f5f2ae6cb6a752c8409efdb7c40893c3ffe))
* **planning:** unify plan approval and label accepted proposals ([#1352](https://github.com/Heey-Global/verity/issues/1352)) ([6a53a3a](https://github.com/Heey-Global/verity/commit/6a53a3a6b41832a61816f073790cf86c30e45df5))
* synchronize PR overview markers and immediate status bar ([#1347](https://github.com/Heey-Global/verity/issues/1347)) ([d70103d](https://github.com/Heey-Global/verity/commit/d70103dfafd03f197a6bfa54af0f166f0371be82))
* **tasks:** require projects and retire General ([#1383](https://github.com/Heey-Global/verity/issues/1383)) ([b502c48](https://github.com/Heey-Global/verity/commit/b502c486d70dd15000af06076106fa4825f82c59))

## [1.60.0](https://github.com/Heey-Global/verity/compare/mobile-v1.59.0...mobile-v1.60.0) (2026-10-08)


### Features

* **meetings:** add Attendee online source to Live Meeting ([#1325](https://github.com/Heey-Global/verity/issues/1325)) ([27f66ba](https://github.com/Heey-Global/verity/commit/27f66ba79dbdc9a602cb229c7b10467503769ec4))
* **mobile:** add web browser access to the devices settings screen ([#1339](https://github.com/Heey-Global/verity/issues/1339)) ([5d68513](https://github.com/Heey-Global/verity/commit/5d68513aa96fa9a3792f6de6f92d9fbccd910d9d))
* **mobile:** mark linked sessions with a violet chain icon ([#1338](https://github.com/Heey-Global/verity/issues/1338)) ([3d10fbc](https://github.com/Heey-Global/verity/commit/3d10fbc1ca6ab4e7735625ed48da1cadfeeb500e))
* **mobile:** reorder sessions within projects by long press ([#1323](https://github.com/Heey-Global/verity/issues/1323)) ([98c77f3](https://github.com/Heey-Global/verity/commit/98c77f30a6f92203cf48a5cc506e598309193d9e))
* **projects:** restrict allowed agents per project ([#1326](https://github.com/Heey-Global/verity/issues/1326)) ([e309754](https://github.com/Heey-Global/verity/commit/e30975490d7b637b0bab69299b14ee7a2da039be))
* **sessions:** allow linking sessions in the same project ([#1317](https://github.com/Heey-Global/verity/issues/1317)) ([c366cf3](https://github.com/Heey-Global/verity/commit/c366cf3749b2621a3de769e1761122a310192457))
* **tasks:** unify task views and add project GitHub issues ([#1342](https://github.com/Heey-Global/verity/issues/1342)) ([01f8e0b](https://github.com/Heey-Global/verity/commit/01f8e0b66e0fc5977bcd40058276c5882a65f66d))


### Bug Fixes

* **mobile:** drop the x86-64 restriction from the pairing screen ([#1344](https://github.com/Heey-Global/verity/issues/1344)) ([0168e0f](https://github.com/Heey-Global/verity/commit/0168e0f051fcd2a65276a2462abdf15f17b893cd))
* **mobile:** move PR status to the session row's second line ([#1321](https://github.com/Heey-Global/verity/issues/1321)) ([a662aa1](https://github.com/Heey-Global/verity/commit/a662aa12575fba2c111951a16151686e92293c38))
* **mobile:** preserve session visibility during drag pickup ([#1328](https://github.com/Heey-Global/verity/issues/1328)) ([dc85aeb](https://github.com/Heey-Global/verity/commit/dc85aeb0385aebb35a0de39a48f1cc0ccec41487))
* **planning:** keep plan proposals compact and collapsible ([#1343](https://github.com/Heey-Global/verity/issues/1343)) ([408f594](https://github.com/Heey-Global/verity/commit/408f59480565b5d7ca7d2a5fd9029886ce604435))
* **planning:** make plan proposals clear and actionable ([#1324](https://github.com/Heey-Global/verity/issues/1324)) ([fd78ac3](https://github.com/Heey-Global/verity/commit/fd78ac3388e089541c1da1d2d6a31c99d00dd11a))
* **sessions:** save link edits with session settings ([#1335](https://github.com/Heey-Global/verity/issues/1335)) ([76ce0e4](https://github.com/Heey-Global/verity/commit/76ce0e455eeb82c8ba4e46cbdb84a908c426f1fe))
* **session:** stabilize cancellation, activity and unread indicators ([#1316](https://github.com/Heey-Global/verity/issues/1316)) ([59f357b](https://github.com/Heey-Global/verity/commit/59f357b2e41095590e581e1745118cec6ac78dc7))
* **tasks:** calm capture flow and polish task editing ([#1320](https://github.com/Heey-Global/verity/issues/1320)) ([3056a73](https://github.com/Heey-Global/verity/commit/3056a73c40d70a7901626bf72ee52e15f0beb324))

## [1.59.0](https://github.com/Heey-Global/verity/compare/mobile-v1.58.0...mobile-v1.59.0) (2026-10-07)


### Features

* **mobile:** mark sessions on the row edge and show sharing in green ([#1296](https://github.com/Heey-Global/verity/issues/1296)) ([495135a](https://github.com/Heey-Global/verity/commit/495135a54f409ce1ea8d8d08e207748349a4fc45))
* **mobile:** move session markers to a trailing icon-and-bar column ([#1307](https://github.com/Heey-Global/verity/issues/1307)) ([a4b4c22](https://github.com/Heey-Global/verity/commit/a4b4c22cf3713c76b865912d3645372ca5c5863c))
* **tasks:** capture card redesign, shared action menu, agent steps end with their session ([#1292](https://github.com/Heey-Global/verity/issues/1292)) ([bed9367](https://github.com/Heey-Global/verity/commit/bed93677b8d93bf68f12c3d60651394a99ebf995))


### Bug Fixes

* **mobile:** avoid overview renders during settings navigation ([#1299](https://github.com/Heey-Global/verity/issues/1299)) ([c91c8e6](https://github.com/Heey-Global/verity/commit/c91c8e64f04de18b4fc281349b3846a59fdcb0c2))
* **mobile:** initialize Unistyles before loading routes ([#1288](https://github.com/Heey-Global/verity/issues/1288)) ([0f89d27](https://github.com/Heey-Global/verity/commit/0f89d27388c3a004aa0ca1c04c0b8e28d6b99a0f))
* **mobile:** keep session swipe actions opaque and add Edit beside Delete ([#1293](https://github.com/Heey-Global/verity/issues/1293)) ([b7057b6](https://github.com/Heey-Global/verity/commit/b7057b6e7ced977faa8d2cc413c12ec7d7d86e79))
* **mobile:** preserve Unistyles state during OTA reloads and bound diagnostics ([#1311](https://github.com/Heey-Global/verity/issues/1311)) ([e597a26](https://github.com/Heey-Global/verity/commit/e597a264ca5516b5285b6d4d4864bd3304a7fd63))
* **mobile:** stabilize meeting UI and isolate research replies ([#1308](https://github.com/Heey-Global/verity/issues/1308)) ([66ec3d5](https://github.com/Heey-Global/verity/commit/66ec3d567c629c534a8674ae5124809969e1e80d))
* **mobile:** subscribe to PR updates after branch prefetch ([#1305](https://github.com/Heey-Global/verity/issues/1305)) ([9c07247](https://github.com/Heey-Global/verity/commit/9c072477d40dc8fe2f20a61440d0a4ad21e4cc00))
* **web:** match browser sign-in to the preview code page ([#1295](https://github.com/Heey-Global/verity/issues/1295)) ([1e84862](https://github.com/Heey-Global/verity/commit/1e848627bbb218243ab9a4d29b41f187dfe56edb))
* **web:** restore layouts and composer behavior and optimize loading ([#1273](https://github.com/Heey-Global/verity/issues/1273)) ([ba34bbb](https://github.com/Heey-Global/verity/commit/ba34bbb6118e5ee92d23ae027dca886c40e94a01))
* **web:** style the composer input and support drag and drop in the browser ([#1297](https://github.com/Heey-Global/verity/issues/1297)) ([dbc0368](https://github.com/Heey-Global/verity/commit/dbc03680831cec0b5dd95ab2112d324924787920))

## [1.58.0](https://github.com/Heey-Global/verity/compare/mobile-v1.57.0...mobile-v1.58.0) (2026-10-07)


### Features

* **live:** replace app polling with shared socket updates ([#1262](https://github.com/Heey-Global/verity/issues/1262)) ([bff9df1](https://github.com/Heey-Global/verity/commit/bff9df116a8175ba29edc07b3c2ba0014213c99f))
* **mobile:** add session favorites, swipe actions and context menu ([#1275](https://github.com/Heey-Global/verity/issues/1275)) ([4b5c745](https://github.com/Heey-Global/verity/commit/4b5c745650a691bcb8cd0d7f9792d055778ced93))
* **mobile:** export update diagnostics from settings ([#1282](https://github.com/Heey-Global/verity/issues/1282)) ([b5046ab](https://github.com/Heey-Global/verity/commit/b5046ab5149546445ecd2294df688c65630f6637))
* **tasks:** quieter task surfaces, agent steps apart, bubble physics ([#1276](https://github.com/Heey-Global/verity/issues/1276)) ([f656a4b](https://github.com/Heey-Global/verity/commit/f656a4bf505c977d3fc30e5dcca6ffadd938018c))

## [1.57.0](https://github.com/Heey-Global/verity/compare/mobile-v1.56.0...mobile-v1.57.0) (2026-10-07)


### Features

* **tasks:** add offline capture and task panel ([#1238](https://github.com/Heey-Global/verity/issues/1238)) ([bb922ea](https://github.com/Heey-Global/verity/commit/bb922ead44386bf51f84ea5e7dc88106f6674685))


### Bug Fixes

* **mobile:** display readable names for all Verity tools ([#1236](https://github.com/Heey-Global/verity/issues/1236)) ([3c59133](https://github.com/Heey-Global/verity/commit/3c591338826d0ba376fab95f5e52ef7c98e6118b))

## [1.56.0](https://github.com/Heey-Global/verity/compare/mobile-v1.55.0...mobile-v1.56.0) (2026-10-06)


### Bug Fixes

* **mobile:** preserve Shift+Enter in prompt composer ([#1235](https://github.com/Heey-Global/verity/issues/1235)) ([d194c38](https://github.com/Heey-Global/verity/commit/d194c3823b929e78fd3f7060784c9a61cc4eaff2))
* **preview:** unify detected server controls and require managed starts ([#1237](https://github.com/Heey-Global/verity/issues/1237)) ([98498d1](https://github.com/Heey-Global/verity/commit/98498d17d851cd342a4c8d69fd9796f25be8d838))

## [1.55.0](https://github.com/Heey-Global/verity/compare/mobile-v1.54.0...mobile-v1.55.0) (2026-10-06)


### Features

* **live:** use one connection per device and route notifications per user ([#1225](https://github.com/Heey-Global/verity/issues/1225)) ([4b7b173](https://github.com/Heey-Global/verity/commit/4b7b173517c3a62cb7edf33fcb1192d1f4774fe4))
* **mobile:** compact issue and branch refs in header and overview ([#1215](https://github.com/Heey-Global/verity/issues/1215)) ([e50cf97](https://github.com/Heey-Global/verity/commit/e50cf975272444bf7aeb6e958a756baafb8885cc))
* **web:** ship browser client in Core Docker image ([#1216](https://github.com/Heey-Global/verity/issues/1216)) ([63bb411](https://github.com/Heey-Global/verity/commit/63bb411ecedce8c687a7025f43f9c1af57db2d4e))


### Bug Fixes

* **mobile:** allow dismissing running server hints ([#1209](https://github.com/Heey-Global/verity/issues/1209)) ([35d3e90](https://github.com/Heey-Global/verity/commit/35d3e907b8d2c8f5ef08c1911c713ba6f79971a9))
* **mobile:** match static folder breadcrumbs to explorer ([#1220](https://github.com/Heey-Global/verity/issues/1220)) ([31ced91](https://github.com/Heey-Global/verity/commit/31ced918a59f28a13fb54a3e4390943b4d2f79eb))
* **planning:** avoid redundant tool approval for plan presentation ([#1205](https://github.com/Heey-Global/verity/issues/1205)) ([dd64496](https://github.com/Heey-Global/verity/commit/dd644967a88e63d431339724e27c84d2fd63ea54))

## [1.54.0](https://github.com/Heey-Global/verity/compare/mobile-v1.53.0...mobile-v1.54.0) (2026-10-06)


### Features

* **dev-servers:** control server lifetime with Local and Shared online ([#1186](https://github.com/Heey-Global/verity/issues/1186)) ([3e5f978](https://github.com/Heey-Global/verity/commit/3e5f9785bf9415bca531381142fd91133236fd6f))
* **dev-servers:** manage session servers from Preview and chat ([#1175](https://github.com/Heey-Global/verity/issues/1175)) ([c8aa031](https://github.com/Heey-Global/verity/commit/c8aa03142ec51b3b454119c334a18ecc7bb186ec))
* **session:** add persistent planning with synchronized plan approvals ([#1163](https://github.com/Heey-Global/verity/issues/1163)) ([c774e2b](https://github.com/Heey-Global/verity/commit/c774e2b218b5fd54d65e7b436cf7ffa882a14d11))
* **web:** add local browser client with cookie sessions ([#1183](https://github.com/Heey-Global/verity/issues/1183)) ([29f8e70](https://github.com/Heey-Global/verity/commit/29f8e701df3263fe8ad575903fe87456ea61c4ff))


### Bug Fixes

* **mobile:** allow slower interactive OTA update checks ([#1182](https://github.com/Heey-Global/verity/issues/1182)) ([20cfef4](https://github.com/Heey-Global/verity/commit/20cfef453ec8e78dc41795a2dac9f058267b3ebb))
* **mobile:** attach session row icons to the model name ([#1181](https://github.com/Heey-Global/verity/issues/1181)) ([38c98ea](https://github.com/Heey-Global/verity/commit/38c98ea0331631fc5f6cf5e6720f6542594775e8))
* **mobile:** even out preview cards and name running servers by state ([#1167](https://github.com/Heey-Global/verity/issues/1167)) ([310848f](https://github.com/Heey-Global/verity/commit/310848f2e209f57c95c683f5cce93bd79208a9f3))
* **mobile:** keep chat-enabled Google services scoped to the session ([#1171](https://github.com/Heey-Global/verity/issues/1171)) ([7df6fcb](https://github.com/Heey-Global/verity/commit/7df6fcb7676ce21cafcf988e84963e15556a532e))
* **mobile:** pin session row icons to the row's right edge ([#1166](https://github.com/Heey-Global/verity/issues/1166)) ([17c5a0d](https://github.com/Heey-Global/verity/commit/17c5a0d308b97f156c5fc21363c862de96527dd8))
* **mobile:** prevent chat scroll jumps with persisted plans ([#1180](https://github.com/Heey-Global/verity/issues/1180)) ([9f7efbc](https://github.com/Heey-Global/verity/commit/9f7efbcec98d0dc02ba281977def2ec8cefc674e))
* **push:** alert audibly when the agent waits on the operator ([#1200](https://github.com/Heey-Global/verity/issues/1200)) ([58a9b13](https://github.com/Heey-Global/verity/commit/58a9b138929e0c84c85018855185db6d8e74fcfa))

## [1.53.0](https://github.com/Heey-Global/verity/compare/mobile-v1.52.0...mobile-v1.53.0) (2026-10-05)


### Features

* **automations:** attach recurring automations to sessions ([#1097](https://github.com/Heey-Global/verity/issues/1097)) ([e1dc7eb](https://github.com/Heey-Global/verity/commit/e1dc7eb9b82d5ac39f0e0b1b8e6e9c643b9c0b76))
* **matrix:** expose import failures to Control and room status ([#1112](https://github.com/Heey-Global/verity/issues/1112)) ([90db73c](https://github.com/Heey-Global/verity/commit/90db73cb77b94001b7a52190e1b44a5d6a936ee9))
* **mobile:** open a session's preview from its list row ([#1154](https://github.com/Heey-Global/verity/issues/1154)) ([c2bb622](https://github.com/Heey-Global/verity/commit/c2bb6222e42074df4d70efddda250aa1c4b319fe))
* **mobile:** show subscription plan and usage on provider settings ([#1142](https://github.com/Heey-Global/verity/issues/1142)) ([e3d2e0f](https://github.com/Heey-Global/verity/commit/e3d2e0f352dcb8c6cff031a8b3c8c83253f8b8cf))
* **preview:** separate target selection from preview access ([#1101](https://github.com/Heey-Global/verity/issues/1101)) ([073384d](https://github.com/Heey-Global/verity/commit/073384d4fcec9933041d37d7c60c93fcdbca453c))
* **remote:** add correlated Core transport diagnostics ([#1150](https://github.com/Heey-Global/verity/issues/1150)) ([809a201](https://github.com/Heey-Global/verity/commit/809a201fe4553fdb8ea8da7183b2e9b844b9b220))
* **session:** show agent plans as a live checklist ([#1148](https://github.com/Heey-Global/verity/issues/1148)) ([45ead02](https://github.com/Heey-Global/verity/commit/45ead02bb1cd547547970e655e59f318153d757f))


### Bug Fixes

* **automation:** default schedules to the user's time zone ([#1117](https://github.com/Heey-Global/verity/issues/1117)) ([f9a6844](https://github.com/Heey-Global/verity/commit/f9a684430b83f6df2b3181815bbf62f2b0dafc03))
* **mobile:** center session name and branch in header ([#1103](https://github.com/Heey-Global/verity/issues/1103)) ([d2d0767](https://github.com/Heey-Global/verity/commit/d2d0767f686fc753d4b86a696adf6e3ba214c37d))
* **mobile:** explain both preview tabs in plain words ([#1144](https://github.com/Heey-Global/verity/issues/1144)) ([6b58371](https://github.com/Heey-Global/verity/commit/6b58371534e0571b42f81812d35915f79f45274a))
* **mobile:** expose OTA update failure diagnostics ([#1152](https://github.com/Heey-Global/verity/issues/1152)) ([4d26cdf](https://github.com/Heey-Global/verity/commit/4d26cdf5bae5dfc6364983035796362b87beadd4))
* **mobile:** open message actions as a menu anchored to the "…" button ([#1110](https://github.com/Heey-Global/verity/issues/1110)) ([dabe408](https://github.com/Heey-Global/verity/commit/dabe4087e7f0a8fed15319036d88d4b75298b11b))
* **mobile:** remove redundant secret store settings entry ([#1129](https://github.com/Heey-Global/verity/issues/1129)) ([4e46bc8](https://github.com/Heey-Global/verity/commit/4e46bc8c35b8ae4b9a6337953cecab3fdcd5b2b3))
* **mobile:** restore direct Google access shortcuts ([#1106](https://github.com/Heey-Global/verity/issues/1106)) ([c54e521](https://github.com/Heey-Global/verity/commit/c54e5211c71674985012e0acf8de02c1f6c9341c))
* **mobile:** restore the welcome screen with a subtle demo link ([#1096](https://github.com/Heey-Global/verity/issues/1096)) ([c692e6e](https://github.com/Heey-Global/verity/commit/c692e6e420517ff18689215d48fe468715900ea1))
* **mobile:** separate Claude and Codex settings ([#1120](https://github.com/Heey-Global/verity/issues/1120)) ([715744d](https://github.com/Heey-Global/verity/commit/715744d789bc7d4d346fcfb3aacded26d0ecd911))
* **mobile:** show a clean empty state for an unconnected Drive tab ([#1113](https://github.com/Heey-Global/verity/issues/1113)) ([2cdfafb](https://github.com/Heey-Global/verity/commit/2cdfafbf19fedd651aa5b4ac1dabfff0fad7e44b))
* **mobile:** show GitHub's pending merge test instead of a dead merge button ([#1105](https://github.com/Heey-Global/verity/issues/1105)) ([94600b1](https://github.com/Heey-Global/verity/commit/94600b1c8a15a35dff395fad8c92558a438dc09d))
* **mobile:** simplify empty session starter cards ([#1108](https://github.com/Heey-Global/verity/issues/1108)) ([9e8c7a2](https://github.com/Heey-Global/verity/commit/9e8c7a27c990b8e0324d09a20636489d68c74aa9))
* **mobile:** simplify Matrix settings and expose connector errors ([#1102](https://github.com/Heey-Global/verity/issues/1102)) ([713ecb4](https://github.com/Heey-Global/verity/commit/713ecb41b3be9966171940fc32f65b8a69e0c4c9))
* **mobile:** split preview into dev server and static file tabs ([#1128](https://github.com/Heey-Global/verity/issues/1128)) ([2a813a3](https://github.com/Heey-Global/verity/commit/2a813a31aad3734206fe8f645f2d8c5402730e04))
* preserve read sessions across restarts and separate update channel settings ([#1111](https://github.com/Heey-Global/verity/issues/1111)) ([1a688a4](https://github.com/Heey-Global/verity/commit/1a688a495520f110e4c841b477bd6c8b55220f37))
* **preview:** allow local connector transport and clarify opening actions ([#1090](https://github.com/Heey-Global/verity/issues/1090)) ([a59dc7d](https://github.com/Heey-Global/verity/commit/a59dc7db4e420f479c5278ca548e0963eeb452e0))
* **secrets:** unify scoped approvals and prevent redundant prompts ([#1139](https://github.com/Heey-Global/verity/issues/1139)) ([06e803e](https://github.com/Heey-Global/verity/commit/06e803e62394619f0054544d509c74b082fe4dce))
* **sessions:** exclude dev-server events from unread badges ([7bc715b](https://github.com/Heey-Global/verity/commit/7bc715b5cbcebf81b346eac2f7ef7e5c3ded889e))

## [1.52.0](https://github.com/Heey-Global/verity/compare/mobile-v1.51.0...mobile-v1.52.0) (2026-10-04)


### Features

* **connections:** unify account setup and project access ([#1063](https://github.com/Heey-Global/verity/issues/1063)) ([fe35252](https://github.com/Heey-Global/verity/commit/fe352520795139caf9ed0b88ec6a21b7f2127fe4))
* **drive:** add approved project file management actions ([#1078](https://github.com/Heey-Global/verity/issues/1078)) ([7f51dee](https://github.com/Heey-Global/verity/commit/7f51deeb81920ede3a82c0e4aac4ce66f02555c9))
* **explorer:** clarify file actions and support renaming ([#1049](https://github.com/Heey-Global/verity/issues/1049)) ([6bd57ed](https://github.com/Heey-Global/verity/commit/6bd57eda6681c21b856ad86b8f945042a98f2d3e))
* **explorer:** edit text files with recoverable version history ([#1061](https://github.com/Heey-Global/verity/issues/1061)) ([6e93566](https://github.com/Heey-Global/verity/commit/6e9356675b72f22d43c8c811ad8e401bce294792))
* **explorer:** render Markdown previews with source toggle ([#1053](https://github.com/Heey-Global/verity/issues/1053)) ([c67d9bc](https://github.com/Heey-Global/verity/commit/c67d9bcdc5015c4a02a2e07b74b87f6716cfd90f))
* **mobile:** add an interactive local demo mode ([#1080](https://github.com/Heey-Global/verity/issues/1080)) ([7aff510](https://github.com/Heey-Global/verity/commit/7aff51066738e923b7fd3b246e5a485d9ac44dac))
* **mobile:** larger session header actions and labeled message menu ([#1077](https://github.com/Heey-Global/verity/issues/1077)) ([b5de410](https://github.com/Heey-Global/verity/commit/b5de410798a1374bc2389a9591539b1d3f8acfe1))
* **preview:** add local sharing and automatic listener discovery ([#1076](https://github.com/Heey-Global/verity/issues/1076)) ([4026bb2](https://github.com/Heey-Global/verity/commit/4026bb2af25ef0aa059011a007363df9d8708dda))
* **settings:** select server prereleases and Google app identities ([#1075](https://github.com/Heey-Global/verity/issues/1075)) ([7074d4f](https://github.com/Heey-Global/verity/commit/7074d4ff4798c05a97b4b692c89007841856743a))


### Bug Fixes

* **explorer:** retain ten snapshots per file ([#1074](https://github.com/Heey-Global/verity/issues/1074)) ([0616520](https://github.com/Heey-Global/verity/commit/0616520e12ceafabccca937c86b8a7c35c85bc73))
* **mobile:** explain Global Knowledge approvals ([#1057](https://github.com/Heey-Global/verity/issues/1057)) ([c688a80](https://github.com/Heey-Global/verity/commit/c688a806f087c3c652b8e63d8d97b8d781740f40))
* **mobile:** stop dictation without re-appending the last utterance ([#1083](https://github.com/Heey-Global/verity/issues/1083)) ([598eac0](https://github.com/Heey-Global/verity/commit/598eac0771a8a1934a7125a5207bc97aa94c079f))
* **pr:** repair failures in background and share adaptive status polling ([#1084](https://github.com/Heey-Global/verity/issues/1084)) ([4334331](https://github.com/Heey-Global/verity/commit/4334331da2e33dcf6ecfb4ac58e700ab4a5ae619))

## [1.51.0](https://github.com/Heey-Global/verity/compare/mobile-v1.50.0...mobile-v1.51.0) (2026-10-03)


### Features

* **mobile:** show reusable premium notice for preview sharing ([#1003](https://github.com/Heey-Global/verity/issues/1003)) ([4015fde](https://github.com/Heey-Global/verity/commit/4015fde3c288fb668576d389c09d8ce21abd77ef))
* **preview:** enforce durable PIN lockout and show locked links ([#1006](https://github.com/Heey-Global/verity/issues/1006)) ([6281a4a](https://github.com/Heey-Global/verity/commit/6281a4a8ca8e729b5eb1ec55818c3910adaf9621))
* **preview:** use six-digit PINs for every share duration ([#1004](https://github.com/Heey-Global/verity/issues/1004)) ([49d1695](https://github.com/Heey-Global/verity/commit/49d1695b61882c3839ff73c5985285571f708d05))
* **release:** add staging channels and production promotion ([#1035](https://github.com/Heey-Global/verity/issues/1035)) ([55a7aea](https://github.com/Heey-Global/verity/commit/55a7aea98f8e2bb3aedbf8d6b84a19c0692ce2de))


### Bug Fixes

* **mobile:** settle chat navigation jumps against measured layout ([#1012](https://github.com/Heey-Global/verity/issues/1012)) ([f378079](https://github.com/Heey-Global/verity/commit/f37807975963bb84d578ac2e8ae96319a831b390))
* show local save only for project file changes ([#1017](https://github.com/Heey-Global/verity/issues/1017)) ([b77f133](https://github.com/Heey-Global/verity/commit/b77f133616fa290511edcecb9881180151592de3))

## [1.50.0](https://github.com/Heey-Global/verity/compare/mobile-v1.49.0...mobile-v1.50.0) (2026-10-02)


### Features

* **mobile:** report heartbeat liveness in the tunnel summary ([#999](https://github.com/Heey-Global/verity/issues/999)) ([91a4e16](https://github.com/Heey-Global/verity/commit/91a4e162e13a9c488ab160dd4ea0f7c82fe745d1))


### Bug Fixes

* **knowledge:** keep sessions usable after source deletion ([#998](https://github.com/Heey-Global/verity/issues/998)) ([33e3495](https://github.com/Heey-Global/verity/commit/33e34958815559bf2a9f408b1387f55df2d9edbe))
* **mobile:** reset keyboard spacing and attachment menu anchors ([#1000](https://github.com/Heey-Global/verity/issues/1000)) ([9d1675f](https://github.com/Heey-Global/verity/commit/9d1675f7f083385c3d29aef3bc8ac098a3191f46))

## [1.49.0](https://github.com/Heey-Global/verity/compare/mobile-v1.48.0...mobile-v1.49.0) (2026-10-02)


### Features

* **remote-control:** show Core's side of each tunnel stream in the app ([#978](https://github.com/Heey-Global/verity/issues/978)) ([b83532a](https://github.com/Heey-Global/verity/commit/b83532a64bf5b56d01fa7aa6eea40c3918eb9dee))


### Bug Fixes

* **mobile:** avoid duplicate dictation results when stopping ([#983](https://github.com/Heey-Global/verity/issues/983)) ([10b6095](https://github.com/Heey-Global/verity/commit/10b609516c8955cad0c12b77c9a31e78d82a3fae))
* **remote-control:** send stream data towards the app in 8 KiB frames ([#980](https://github.com/Heey-Global/verity/issues/980)) ([25db259](https://github.com/Heey-Global/verity/commit/25db259f9125a903ac7bd356847d82858ab20a41))

## [1.48.0](https://github.com/Heey-Global/verity/compare/mobile-v1.47.0...mobile-v1.48.0) (2026-10-01)


### Features

* **remote-control:** show Core tunnel streams in mobile diagnostics ([#970](https://github.com/Heey-Global/verity/issues/970)) ([dcb210c](https://github.com/Heey-Global/verity/commit/dcb210cebda6ebe974f7db00b2018c14238fb0a2))


### Performance Improvements

* **mobile:** reuse transcript snapshots and batch rendering ([#973](https://github.com/Heey-Global/verity/issues/973)) ([c03d81a](https://github.com/Heey-Global/verity/commit/c03d81a809e585a866f62b310c960dddace8985f))
* **mobile:** shorten session and settings loading paths ([#969](https://github.com/Heey-Global/verity/issues/969)) ([1447db8](https://github.com/Heey-Global/verity/commit/1447db8cd77819406a61592ea2f502f8064272e0))
* reuse pinned HTTP connections and cache event projections ([#975](https://github.com/Heey-Global/verity/issues/975)) ([aba7a34](https://github.com/Heey-Global/verity/commit/aba7a342800bae353675d05a51963aac38f8a79c))

## [1.47.0](https://github.com/Heey-Global/verity/compare/mobile-v1.46.0...mobile-v1.47.0) (2026-10-01)


### Features

* **google:** add session Calendar and Contacts with incremental consent ([#956](https://github.com/Heey-Global/verity/issues/956)) ([55bfcd6](https://github.com/Heey-Global/verity/commit/55bfcd626fbef940a07c93a3660cfae9c26939d9))
* **mobile:** announce server updates with a banner and a dedicated screen ([#962](https://github.com/Heey-Global/verity/issues/962)) ([fda350c](https://github.com/Heey-Global/verity/commit/fda350c8dfc92503995980c55e0667a167aed669))
* **mobile:** pick what to share before setting up the preview link ([#952](https://github.com/Heey-Global/verity/issues/952)) ([f64d8a1](https://github.com/Heey-Global/verity/commit/f64d8a1c0a0fcbec77a04381eb3a7e41f183028b))
* **mobile:** redesign live meeting screen ([#951](https://github.com/Heey-Global/verity/issues/951)) ([999772f](https://github.com/Heey-Global/verity/commit/999772fedadca11579583186f400e2d12e34fab7))
* **mobile:** show release notes for a pending server update ([#964](https://github.com/Heey-Global/verity/issues/964)) ([0d9f94d](https://github.com/Heey-Global/verity/commit/0d9f94de5414bd3cee4ab5238ff9581cf69aacdc))


### Bug Fixes

* **mobile:** clarify editable session names and disable unchanged saves ([#948](https://github.com/Heey-Global/verity/issues/948)) ([95451f1](https://github.com/Heey-Global/verity/commit/95451f11b145909af658fe07c824792cf6aba69f))
* **mobile:** expose remote diagnostics without Core settings ([#963](https://github.com/Heey-Global/verity/issues/963)) ([d0961b2](https://github.com/Heey-Global/verity/commit/d0961b272d67218dabc8901131797af060beaead))
* **mobile:** float the project picker over session settings ([#941](https://github.com/Heey-Global/verity/issues/941)) ([d5d5185](https://github.com/Heey-Global/verity/commit/d5d51851883f1649636dca41242f55d6af0751e7))
* **mobile:** retry stalled Remote Control reads through alternate proxy ([#945](https://github.com/Heey-Global/verity/issues/945)) ([c1fddb9](https://github.com/Heey-Global/verity/commit/c1fddb9fc0223c7cf7301a3f7d63b4c3672ddb58))
* **release:** keep mobile fixtures out of server releases ([#939](https://github.com/Heey-Global/verity/issues/939)) ([c90a278](https://github.com/Heey-Global/verity/commit/c90a2789ee338ece2d59636f15c5106df720a2c5))
* report a server update the Updater accepted instead of a failed start ([#947](https://github.com/Heey-Global/verity/issues/947)) ([6c830db](https://github.com/Heey-Global/verity/commit/6c830db7a6852a9a15baa4f9d9d0a296c1c91b08))

## [1.46.0](https://github.com/Heey-Global/verity/compare/mobile-v1.45.0...mobile-v1.46.0) (2026-09-30)


### Features

* **preview:** share session dev servers over Uplink ([#934](https://github.com/Heey-Global/verity/issues/934)) ([bdaeda2](https://github.com/Heey-Global/verity/commit/bdaeda2cad3a2767caf5935f90dba6891e1aa169))


### Bug Fixes

* **mobile:** adopt scene lifecycle to prevent iOS 27 launch crash ([#936](https://github.com/Heey-Global/verity/issues/936)) ([add0d0b](https://github.com/Heey-Global/verity/commit/add0d0b3b8632d20459b4bde5eba7656888866a8))

## [1.45.0](https://github.com/Heey-Global/verity/compare/mobile-v1.44.0...mobile-v1.45.0) (2026-09-30)


### ⚠ BREAKING CHANGES

* **tasks:** Remove GET /issues and /tasks routes and the mobile task API.

### Features

* **meeting:** add live speakers and in-screen answers ([#920](https://github.com/Heey-Global/verity/issues/920)) ([b88a606](https://github.com/Heey-Global/verity/commit/b88a60694407502a858bd74041d805c660a11cf1))
* **mobile:** print and share previewed files as PDF ([#925](https://github.com/Heey-Global/verity/issues/925)) ([3b0738d](https://github.com/Heey-Global/verity/commit/3b0738da6b694f605404945364a0e52f26db3285))
* **mobile:** tap haptically when a permission prompt blocks the agent ([#924](https://github.com/Heey-Global/verity/issues/924)) ([40a99e5](https://github.com/Heey-Global/verity/commit/40a99e51a907fb7c5889d4d303120d43d6005ae0))


### Code Refactoring

* **tasks:** remove retired issues and plan board ([#922](https://github.com/Heey-Global/verity/issues/922)) ([663e4c5](https://github.com/Heey-Global/verity/commit/663e4c593ba03bc99884159362a1144ef8f26e8f))

## [1.44.0](https://github.com/Heey-Global/verity/compare/mobile-v1.43.0...mobile-v1.44.0) (2026-09-29)


### Features

* **meeting:** classify spoken requests and preserve note drafts ([#914](https://github.com/Heey-Global/verity/issues/914)) ([7d0446d](https://github.com/Heey-Global/verity/commit/7d0446da86ecf846ec9eb0a00961a49dcf14faeb))
* **preview:** offer shares up to 30 days ([#912](https://github.com/Heey-Global/verity/issues/912)) ([bbe0ac5](https://github.com/Heey-Global/verity/commit/bbe0ac596a2ec3d74255294a76dc596441d86769))
* **preview:** save and share PINs across devices ([#905](https://github.com/Heey-Global/verity/issues/905)) ([209b276](https://github.com/Heey-Global/verity/commit/209b2762f8adaccf7f9e634723f7ba91f47bec3b))


### Bug Fixes

* **mobile:** restore direct routing promptly after resume ([#907](https://github.com/Heey-Global/verity/issues/907)) ([597f508](https://github.com/Heey-Global/verity/commit/597f508cdcfe681448ec1633e32cfc24d92ec635))
* **mobile:** stabilize chat navigation jumps ([#910](https://github.com/Heey-Global/verity/issues/910)) ([af55254](https://github.com/Heey-Global/verity/commit/af55254e5278959356ad079ff8afcd988972fec0))
* **remote-control:** preserve native TLS causes and test production tunnel ([#904](https://github.com/Heey-Global/verity/issues/904)) ([443b6b8](https://github.com/Heey-Global/verity/commit/443b6b891e21c9c9b8daaf86e4d1a0e5aa9b1f77))

## [1.43.0](https://github.com/Heey-Global/verity/compare/mobile-v1.42.0...mobile-v1.43.0) (2026-09-29)


### Features

* **meeting:** analyze live transcripts for shared insights ([#894](https://github.com/Heey-Global/verity/issues/894)) ([bb10291](https://github.com/Heey-Global/verity/commit/bb102914f6176a27912f7a5537b0c5ee626d1294))
* **meeting:** compare live claims with project knowledge ([#900](https://github.com/Heey-Global/verity/issues/900)) ([08bbc2a](https://github.com/Heey-Global/verity/commit/08bbc2a475647fd33fcbd9deaddc3ad2eabf3878))
* **meeting:** start session requests from direct speech ([#903](https://github.com/Heey-Global/verity/issues/903)) ([00918f8](https://github.com/Heey-Global/verity/commit/00918f8fea6cc33ae1165670a314620c9c8a8d34))


### Bug Fixes

* **mobile:** complete history jumps behind loading cover ([#899](https://github.com/Heey-Global/verity/issues/899)) ([88a982b](https://github.com/Heey-Global/verity/commit/88a982b27caf67695bbe830afba755db9080bb5f))
* **mobile:** load session image links through the pinned transport ([#901](https://github.com/Heey-Global/verity/issues/901)) ([064368d](https://github.com/Heey-Global/verity/commit/064368dfd4050775a825c4bd1bb755455d5d1c56))
* **preview:** serve session files and style public pages ([#896](https://github.com/Heey-Global/verity/issues/896)) ([a530286](https://github.com/Heey-Global/verity/commit/a530286e3b5408b2e0d6cbcc6205f9073a1ea798))
* **remote-control:** trace tunnel bytes and TLS probe progress ([#895](https://github.com/Heey-Global/verity/issues/895)) ([6ae6b8e](https://github.com/Heey-Global/verity/commit/6ae6b8ebfc8f9fc26893256fd80ea554cd076c43))

## [1.42.0](https://github.com/Heey-Global/verity/compare/mobile-v1.41.0...mobile-v1.42.0) (2026-09-29)


### Features

* **meeting:** sync live transcripts and notes across devices ([#888](https://github.com/Heey-Global/verity/issues/888)) ([3465ba7](https://github.com/Heey-Global/verity/commit/3465ba7ab3e3ad03730de1c519eeae1c2ce35c6f))
* **mobile:** add movable live meeting controls ([#884](https://github.com/Heey-Global/verity/issues/884)) ([eefd514](https://github.com/Heey-Global/verity/commit/eefd51452d593534f192570782b127e9a63c6749))


### Bug Fixes

* **uplink:** unlock mobile credentials before remote startup ([#874](https://github.com/Heey-Global/verity/issues/874)) ([abcbfce](https://github.com/Heey-Global/verity/commit/abcbfce2682572df66a75c07375e9a7e511a0285))

## [1.41.0](https://github.com/Heey-Global/verity/compare/mobile-v1.40.0...mobile-v1.41.0) (2026-09-28)


### Features

* **mobile:** add continuous voice dictation ([#860](https://github.com/Heey-Global/verity/issues/860)) ([6cd1452](https://github.com/Heey-Global/verity/commit/6cd14527ec31256745cd12191e4da06f604847f6))
* **mobile:** add iPad microphone shortcut ([#863](https://github.com/Heey-Global/verity/issues/863)) ([6a9f835](https://github.com/Heey-Global/verity/commit/6a9f835be4c9cc617a79440ceefe9cfcc714dcfe))
* **mobile:** add local live meeting capture with Nemotron ([#868](https://github.com/Heey-Global/verity/issues/868)) ([552764b](https://github.com/Heey-Global/verity/commit/552764b6ee199a9de7482108f356bd56b6256ac5))
* **uplink:** add connection diagnostics to public preview settings ([#865](https://github.com/Heey-Global/verity/issues/865)) ([701b1d9](https://github.com/Heey-Global/verity/commit/701b1d9c0887f2589531ec6391530c62f11cfef2))


### Bug Fixes

* **mobile:** ease continuous dictation countdown ([#862](https://github.com/Heey-Global/verity/issues/862)) ([5093884](https://github.com/Heey-Global/verity/commit/50938848cc0f41ba06deb3bd3a3df8830692f9e1))
* **mobile:** expose remote tunnel stream diagnostics ([#872](https://github.com/Heey-Global/verity/issues/872)) ([d739442](https://github.com/Heey-Global/verity/commit/d739442a15216f6152a1b44a2afd69919e292972))
* **preview:** use shared explorer rows in preview sheet ([#864](https://github.com/Heey-Global/verity/issues/864)) ([1e0dda2](https://github.com/Heey-Global/verity/commit/1e0dda2e81bce05d0b3b545eb4e4dc0abffc2c28))

## [1.40.0](https://github.com/Heey-Global/verity/compare/mobile-v1.39.0...mobile-v1.40.0) (2026-09-28)


### Bug Fixes

* **mobile:** prepare native 1.40.0 after failed build ([#854](https://github.com/Heey-Global/verity/issues/854)) ([95dfb18](https://github.com/Heey-Global/verity/commit/95dfb181e038499bad2032f8604ddd9f33005a47))
* **remote-control:** clarify mobile failures and trace connection stages ([#855](https://github.com/Heey-Global/verity/issues/855)) ([a6371e3](https://github.com/Heey-Global/verity/commit/a6371e31d9b1a0d544572398516a84e4f5a24bb9))

## [1.39.0](https://github.com/Heey-Global/verity/compare/mobile-v1.38.0...mobile-v1.39.0) (2026-09-28)


### Bug Fixes

* **mobile:** repair live STT runtime and interim updates ([#850](https://github.com/Heey-Global/verity/issues/850)) ([b90836a](https://github.com/Heey-Global/verity/commit/b90836a2d1f1119a9a6789a60c6ce4b4cc572343))
* **remote-control:** stop dropping idle and long-lived sessions ([#849](https://github.com/Heey-Global/verity/issues/849)) ([1883b3a](https://github.com/Heey-Global/verity/commit/1883b3a0af37b615e898906f4147882602202f41))

## [1.38.0](https://github.com/Heey-Global/verity/compare/mobile-v1.37.0...mobile-v1.38.0) (2026-09-28)


### Features

* **mobile:** add live STT engine test screen ([#840](https://github.com/Heey-Global/verity/issues/840)) ([66e4954](https://github.com/Heey-Global/verity/commit/66e495472274729fdeb678c0785f099d6b1ce809))
* **preview:** share static session worktrees via Uplink ([#848](https://github.com/Heey-Global/verity/issues/848)) ([c46928f](https://github.com/Heey-Global/verity/commit/c46928f49085fec88dd35e5e20139b85872911d9))

## [1.37.0](https://github.com/Heey-Global/verity/compare/mobile-v1.36.0...mobile-v1.37.0) (2026-09-28)


### Bug Fixes

* **mobile:** avoid reset after remote stream completion ([#843](https://github.com/Heey-Global/verity/issues/843)) ([213085e](https://github.com/Heey-Global/verity/commit/213085ef169620be0c26457014f540030980ee68))
* **mobile:** prefetch chat history earlier during scrolling ([#827](https://github.com/Heey-Global/verity/issues/827)) ([34271f7](https://github.com/Heey-Global/verity/commit/34271f795637d9347408f757c01de26b16015b56))
* **mobile:** recover failed Uplink reads through direct route ([#832](https://github.com/Heey-Global/verity/issues/832)) ([709404a](https://github.com/Heey-Global/verity/commit/709404afceb68779f3a1fa936ffd28dcb4d7ee93))
* **mobile:** validate remote routing and expose connection failures ([#830](https://github.com/Heey-Global/verity/issues/830)) ([f4a5e7c](https://github.com/Heey-Global/verity/commit/f4a5e7c509fe3a146e02ac24c7f60af25e376771))

## [1.36.0](https://github.com/Heey-Global/verity/compare/mobile-v1.35.0...mobile-v1.36.0) (2026-09-27)


### Features

* **mobile:** connect paired devices through Uplink remote control ([#821](https://github.com/Heey-Global/verity/issues/821)) ([aa14320](https://github.com/Heey-Global/verity/commit/aa143201dd9338caa3238aba615fa572ced8a29f))


### Bug Fixes

* **gmail:** remove unchanged draft after approved send ([#808](https://github.com/Heey-Global/verity/issues/808)) ([5a0f2a2](https://github.com/Heey-Global/verity/commit/5a0f2a29469cf7654611f861319729abdf34d1a0))
* **mobile:** queue local sockets for remote stream capacity ([#824](https://github.com/Heey-Global/verity/issues/824)) ([1a8eb68](https://github.com/Heey-Global/verity/commit/1a8eb68c97d924df1b4a2b0ee02ba58254368963))

## [1.35.0](https://github.com/Heey-Global/verity/compare/mobile-v1.34.0...mobile-v1.35.0) (2026-09-27)


### Features

* **integrations:** import Matrix chats into project knowledge ([#703](https://github.com/Heey-Global/verity/issues/703)) ([974d14b](https://github.com/Heey-Global/verity/commit/974d14bcc6491312c4584e5d352235f12f8cfab4))
* **mobile:** add opt-in remote control smoke request ([#799](https://github.com/Heey-Global/verity/issues/799)) ([907e88b](https://github.com/Heey-Global/verity/commit/907e88ba004d0e25bef1cd2ae29e4cef50ce0b25))
* **mobile:** group model picker and pin OpenCode model order ([#728](https://github.com/Heey-Global/verity/issues/728)) ([ff7ff46](https://github.com/Heey-Global/verity/commit/ff7ff464d164c89d602463bde0e3fb208ef341fb))
* **mobile:** save local session work to project ([#739](https://github.com/Heey-Global/verity/issues/739)) ([a50760a](https://github.com/Heey-Global/verity/commit/a50760a85a05172768ddfa5cf6f722914d3e0b44))
* **sessions:** link agents across projects ([#736](https://github.com/Heey-Global/verity/issues/736)) ([70f9184](https://github.com/Heey-Global/verity/commit/70f9184c48f7515fa982154c996213f960d0102e))
* **sessions:** move sessions between local projects ([#708](https://github.com/Heey-Global/verity/issues/708)) ([e16056b](https://github.com/Heey-Global/verity/commit/e16056b251ddcccd87fca58f82dcbf9f9cd71756))


### Bug Fixes

* **integrations:** configure Matrix account in Verity settings ([#714](https://github.com/Heey-Global/verity/issues/714)) ([c89df9d](https://github.com/Heey-Global/verity/commit/c89df9d345be0a5a4eb98a78b376642e92e91f0d))
* **integrations:** restore overview and show Matrix setup errors ([#717](https://github.com/Heey-Global/verity/issues/717)) ([abbf7e4](https://github.com/Heey-Global/verity/commit/abbf7e401fb1ebd4f7cd7a30e5307ef60951f0d3))
* **mobile:** choose Matrix room project from server settings ([#745](https://github.com/Heey-Global/verity/issues/745)) ([b5bb074](https://github.com/Heey-Global/verity/commit/b5bb07412f38c5ea9ab668076eff53e595170a60))
* **mobile:** clarify Matrix room connection state ([#757](https://github.com/Heey-Global/verity/issues/757)) ([ec0c2e3](https://github.com/Heey-Global/verity/commit/ec0c2e3047dc200e4ca89a23f248fd3d31ce0887))
* **mobile:** keep dragged projects anchored to the finger ([#707](https://github.com/Heey-Global/verity/issues/707)) ([49e3772](https://github.com/Heey-Global/verity/commit/49e377235ba752727113b3efaf27f555cef7e317))
* **mobile:** let session settings scroll and show link failures ([#746](https://github.com/Heey-Global/verity/issues/746)) ([8fc940e](https://github.com/Heey-Global/verity/commit/8fc940e306d2facbf3d981822bd9cb137eaa6b3f))
* **mobile:** make Matrix account form reflect its save state ([#727](https://github.com/Heey-Global/verity/issues/727)) ([bd50611](https://github.com/Heey-Global/verity/commit/bd50611b43ae4dc0c0e039a317bc085a3fe232bb))
* **mobile:** move Matrix settings under Connected services ([#723](https://github.com/Heey-Global/verity/issues/723)) ([992d172](https://github.com/Heey-Global/verity/commit/992d1726ea1f4512ed94dd2fb0e7babd138e56e5))
* **mobile:** open project settings directly ([#731](https://github.com/Heey-Global/verity/issues/731)) ([7168c69](https://github.com/Heey-Global/verity/commit/7168c69294e45d9cd087a1bc659286423f4f6fc4))
* **mobile:** prefetch older chat history before scroll edge ([#732](https://github.com/Heey-Global/verity/issues/732)) ([b9979a9](https://github.com/Heey-Global/verity/commit/b9979a935e27d19a61a1c6e79550a95654e7bf08))
* **mobile:** restore floating project drag with safe ref cleanup ([#712](https://github.com/Heey-Global/verity/issues/712)) ([02dd64b](https://github.com/Heey-Global/verity/commit/02dd64b2a93d126b91d84709f91a117c65823fcf))
* **mobile:** simplify project settings overview ([#735](https://github.com/Heey-Global/verity/issues/735)) ([877fba2](https://github.com/Heey-Global/verity/commit/877fba2f3b5ed6ee1b7a70030d879c3ccaeb7858))
* **mobile:** unify session settings and project selection ([#719](https://github.com/Heey-Global/verity/issues/719)) ([1eaad62](https://github.com/Heey-Global/verity/commit/1eaad62fee1ae55a74960237a16f5dcc0d156bef))
* **session-links:** keep message approvals until decided ([#796](https://github.com/Heey-Global/verity/issues/796)) ([b1a2519](https://github.com/Heey-Global/verity/commit/b1a2519c80750590abddf86083ee5c4e55332488))


### Reverts

* **mobile:** restore the project reorder from build 1.34.0 ([#709](https://github.com/Heey-Global/verity/issues/709)) ([c57330d](https://github.com/Heey-Global/verity/commit/c57330de74cc9e4ea3ce68bfe977a2e65eb996ba))

## [1.34.0](https://github.com/Heey-Global/verity/compare/mobile-v1.33.0...mobile-v1.34.0) (2026-09-24)


### Features

* add managed knowledge library with project access grants ([#526](https://github.com/Heey-Global/verity/issues/526)) ([e92ca3b](https://github.com/Heey-Global/verity/commit/e92ca3b8701c798406536aa46129daa19ec128b3))
* **drive:** browse shared drives ([#688](https://github.com/Heey-Global/verity/issues/688)) ([8b270d6](https://github.com/Heey-Global/verity/commit/8b270d60860c3723ab04cdb6cd9b5b55006b8f8b))
* **drive:** connect project folders ([#669](https://github.com/Heey-Global/verity/issues/669)) ([2fe210e](https://github.com/Heey-Global/verity/commit/2fe210e63e42c4fffd36ba9628cd92b1f036b7a8))
* **explorer:** delete files across roots ([#647](https://github.com/Heey-Global/verity/issues/647)) ([eb35172](https://github.com/Heey-Global/verity/commit/eb35172f39863b0f1635f9012b020be429866adb))
* **gmail:** add session reading and drafts ([#670](https://github.com/Heey-Global/verity/issues/670)) ([37f2e61](https://github.com/Heey-Global/verity/commit/37f2e6118859f75afee17f0d55f0ba45ab0072e1))
* **gmail:** require approval before sending drafts ([#692](https://github.com/Heey-Global/verity/issues/692)) ([24481ab](https://github.com/Heey-Global/verity/commit/24481ab2491c1a198a9c2bc2d68b7f61cb234b92))
* **knowledge:** add managed project wikis ([#539](https://github.com/Heey-Global/verity/issues/539)) ([f9476a3](https://github.com/Heey-Global/verity/commit/f9476a3b79850d911d2c63bcf363189d450d0f4b))
* **knowledge:** add writable insights and shared publishing ([#651](https://github.com/Heey-Global/verity/issues/651)) ([917d95b](https://github.com/Heey-Global/verity/commit/917d95beac1efd9c48c9663d0803f807987239a2))
* **knowledge:** automate wiki maintenance ([#566](https://github.com/Heey-Global/verity/issues/566)) ([6e77fe9](https://github.com/Heey-Global/verity/commit/6e77fe9ece6a1655d6fbf89a93af271221da79a9))
* **mobile:** add iPad Knowledge split view ([#598](https://github.com/Heey-Global/verity/issues/598)) ([a76b694](https://github.com/Heey-Global/verity/commit/a76b694eb3692fe8b70e3925fb6ffb0ae56a9409))
* **mobile:** clarify attachment menu actions ([#627](https://github.com/Heey-Global/verity/issues/627)) ([e90cffc](https://github.com/Heey-Global/verity/commit/e90cffc9ddb90d825b291e1131d1a1ac3ce961a1))
* **mobile:** improve paired device management ([#469](https://github.com/Heey-Global/verity/issues/469)) ([f16b76d](https://github.com/Heey-Global/verity/commit/f16b76de124619b75a689a668d16bd4122e544cb))
* **mobile:** organize settings with expandable details ([#440](https://github.com/Heey-Global/verity/issues/440)) ([bb147cb](https://github.com/Heey-Global/verity/commit/bb147cb6cfbd6c965bc55fce1bf886f1acbfdb89))
* **mobile:** show sleeping projects with moon icon ([#553](https://github.com/Heey-Global/verity/issues/553)) ([132848a](https://github.com/Heey-Global/verity/commit/132848a499bad5420a53c68964b104312121480f))
* **mobile:** show transient dependency status ([#579](https://github.com/Heey-Global/verity/issues/579)) ([422e76f](https://github.com/Heey-Global/verity/commit/422e76fab7420db941b09280755ea1ea79efcecb))
* **opencode:** add reliable model selection ([#453](https://github.com/Heey-Global/verity/issues/453)) ([12e715e](https://github.com/Heey-Global/verity/commit/12e715e41d5859a91b96afa8465caf5d39b1251e))
* **server:** add project sandbox sleep and wake ([#538](https://github.com/Heey-Global/verity/issues/538)) ([5e8054b](https://github.com/Heey-Global/verity/commit/5e8054b8f938b20ddc3a7b7ffd57509bdde942de))
* **workspace:** edit Google Docs and Sheets ([#503](https://github.com/Heey-Global/verity/issues/503)) ([d72ae01](https://github.com/Heey-Global/verity/commit/d72ae0163f5af3a64e448b766bb185ff2a5fd492))


### Bug Fixes

* **attachments:** report empty files before send ([#648](https://github.com/Heey-Global/verity/issues/648)) ([7ea0d65](https://github.com/Heey-Global/verity/commit/7ea0d65570c8577478f665c30942a25f4c72c8cd))
* **drive:** link unconfigured explorer to settings ([#693](https://github.com/Heey-Global/verity/issues/693)) ([b6b9ac3](https://github.com/Heey-Global/verity/commit/b6b9ac306275925452acf7e6a783b418902208e6))
* **drive:** restore use-in-chat action ([#685](https://github.com/Heey-Global/verity/issues/685)) ([8b21628](https://github.com/Heey-Global/verity/commit/8b21628d1c2165f0148790efa10d228778412d81))
* **drive:** stabilize project folder browsing ([#680](https://github.com/Heey-Global/verity/issues/680)) ([d934ffc](https://github.com/Heey-Global/verity/commit/d934ffc4a54be524e2cbd0111f214d38dc9d5908))
* **files:** verify knowledge explorer roots ([#629](https://github.com/Heey-Global/verity/issues/629)) ([d0bb634](https://github.com/Heey-Global/verity/commit/d0bb63468377183861538a6da5dbc215db1d26b5))
* **knowledge:** complete isolated home before ownership handoff ([#597](https://github.com/Heey-Global/verity/issues/597)) ([7373344](https://github.com/Heey-Global/verity/commit/7373344de46ec3c591ed15c22f386a4392d7cd99))
* **knowledge:** hide unadded repositories ([#556](https://github.com/Heey-Global/verity/issues/556)) ([c4a7c64](https://github.com/Heey-Global/verity/commit/c4a7c64e8eb19ca3d52cdd75d710cdfe3065682c))
* **knowledge:** require a global maintenance model ([#590](https://github.com/Heey-Global/verity/issues/590)) ([fa8b5b1](https://github.com/Heey-Global/verity/commit/fa8b5b1360b979e2805cdd80aaa9341280ed56bd))
* **knowledge:** streamline explorer and enable access across model backends ([#531](https://github.com/Heey-Global/verity/issues/531)) ([d213999](https://github.com/Heey-Global/verity/commit/d213999edc8f4eabcee56952420f47eeee880744))
* **mobile:** align settings row icons ([#506](https://github.com/Heey-Global/verity/issues/506)) ([a72c435](https://github.com/Heey-Global/verity/commit/a72c4354bdbd7ca6b4af4e81e09b3d9e2082590e))
* **mobile:** avoid duplicate Knowledge action on iPad ([#594](https://github.com/Heey-Global/verity/issues/594)) ([296ce3a](https://github.com/Heey-Global/verity/commit/296ce3a4c792f22ecbd03de80edc1e97ca315b79))
* **mobile:** compact iPhone landscape chat ([#633](https://github.com/Heey-Global/verity/issues/633)) ([0bd7071](https://github.com/Heey-Global/verity/commit/0bd7071913148e8a98eaf033991cb8cb613b9120))
* **mobile:** handle the keyboard through one controller everywhere ([#537](https://github.com/Heey-Global/verity/issues/537)) ([7bc27d8](https://github.com/Heey-Global/verity/commit/7bc27d8e5e1e18b32f689944c92300dca1ca2444))
* **mobile:** ignore stale project fold animations ([#479](https://github.com/Heey-Global/verity/issues/479)) ([b157192](https://github.com/Heey-Global/verity/commit/b1571929a7929195f0b4923ed529c0d1539f28ba))
* **mobile:** keep Knowledge navigation header stable ([#599](https://github.com/Heey-Global/verity/issues/599)) ([d5a4c29](https://github.com/Heey-Global/verity/commit/d5a4c29e06babb679788f15d06878ef19a2928d4))
* **mobile:** keep project dragging under the finger and pin usage meters ([#496](https://github.com/Heey-Global/verity/issues/496)) ([9702356](https://github.com/Heey-Global/verity/commit/97023560ebf6f577014bcc42c6a467834326339b))
* **mobile:** keep project reordering from stranding collapsed groups ([#466](https://github.com/Heey-Global/verity/issues/466)) ([a008217](https://github.com/Heey-Global/verity/commit/a008217f4140fc659b97ca7a587dd5b3a3709ead))
* **mobile:** keep projects collapsed during sync ([#476](https://github.com/Heey-Global/verity/issues/476)) ([26cdfdd](https://github.com/Heey-Global/verity/commit/26cdfdd20e49dbb01ecd5fa76cd39de240cfafb0))
* **mobile:** move linked Google file below session header ([#522](https://github.com/Heey-Global/verity/issues/522)) ([5a8b516](https://github.com/Heey-Global/verity/commit/5a8b5162866a05503285e2ee3b0bafb2686c7c3b))
* **mobile:** preserve project drag position when folding clamps scroll ([#500](https://github.com/Heey-Global/verity/issues/500)) ([465b7a1](https://github.com/Heey-Global/verity/commit/465b7a1f583899817723a67f8891d9cf6e2eb73a))
* **mobile:** prevent overscroll during project reordering ([#468](https://github.com/Heey-Global/verity/issues/468)) ([bbb8147](https://github.com/Heey-Global/verity/commit/bbb81471e33ff3fc66bf55a02a505ea500f9b307))
* **mobile:** reconnect Google Drive from workspace picker ([#519](https://github.com/Heey-Global/verity/issues/519)) ([85828d4](https://github.com/Heey-Global/verity/commit/85828d48f92667096109ab285bedd12b6e3fde86))
* **mobile:** render project folds immediately ([#483](https://github.com/Heey-Global/verity/issues/483)) ([bc4c538](https://github.com/Heey-Global/verity/commit/bc4c5380572f83f8e0f4f7055a912a7e930f18e3))
* **mobile:** retain project gesture while folding the list ([#524](https://github.com/Heey-Global/verity/issues/524)) ([0263ddf](https://github.com/Heey-Global/verity/commit/0263ddf98dc25a6f6e5b2c593dfd611c97b66fed))
* **mobile:** search OpenCode models and preserve availability selections ([#462](https://github.com/Heey-Global/verity/issues/462)) ([56d8a94](https://github.com/Heey-Global/verity/commit/56d8a94a1aa41d9e14ccaf1fb4aa8918f536d2c1))
* **mobile:** set project fold visibility explicitly ([#492](https://github.com/Heey-Global/verity/issues/492)) ([9e4b8cd](https://github.com/Heey-Global/verity/commit/9e4b8cd14cdcb1f36bea49ea449755c30ed86647))
* **mobile:** show configured OpenCode models in project sessions ([#451](https://github.com/Heey-Global/verity/issues/451)) ([bb1651d](https://github.com/Heey-Global/verity/commit/bb1651df966ca9e747f36fecde0c601eee157073))
* **mobile:** show files when expanding Knowledge folders ([#595](https://github.com/Heey-Global/verity/issues/595)) ([5a947e1](https://github.com/Heey-Global/verity/commit/5a947e1036dd4158c5aa6a3bd24a92d7912047b7))
* **mobile:** smooth project collapse and reordering ([#455](https://github.com/Heey-Global/verity/issues/455)) ([2458a86](https://github.com/Heey-Global/verity/commit/2458a8654368077d0c0ad72899b2225843d563e8))
* **mobile:** unify project status labels and pulse the magenta dot ([#634](https://github.com/Heey-Global/verity/issues/634)) ([35aaf51](https://github.com/Heey-Global/verity/commit/35aaf517a4932d2188b4a5ee9ced0eefdca1c6ed))
* **mobile:** use provider icons in settings ([#509](https://github.com/Heey-Global/verity/issues/509)) ([c9cb866](https://github.com/Heey-Global/verity/commit/c9cb866fe26d13062b4e7161207ebb0cbf690bce))
* **release:** ignore stale server release drafts ([#461](https://github.com/Heey-Global/verity/issues/461)) ([2f9e12a](https://github.com/Heey-Global/verity/commit/2f9e12a32997af3da1664ed34e57d4906f9630a4))
* **server:** answer project fold writes from the written row ([#497](https://github.com/Heey-Global/verity/issues/497)) ([d5620ac](https://github.com/Heey-Global/verity/commit/d5620ac6fe6e34a27dc0c16fa4020159ed9fedec))
* **server:** stop reporting an unrecorded sandbox toolkit as possible drift ([#686](https://github.com/Heey-Global/verity/issues/686)) ([9a7f8de](https://github.com/Heey-Global/verity/commit/9a7f8de44a0e24ad85fa59b7d909c95de8a6bec3))
* **server:** surface sandbox updates blocked by running turns ([#446](https://github.com/Heey-Global/verity/issues/446)) ([50b74fc](https://github.com/Heey-Global/verity/commit/50b74fcd5cb2d79370ff7bcfcf1221445f694f8c))
* **server:** validate public preview artifacts ([#673](https://github.com/Heey-Global/verity/issues/673)) ([3f15f06](https://github.com/Heey-Global/verity/commit/3f15f06e63ef82d82d6c1b5687343cc626de3840))
* **workspace:** add Google OAuth client ID setting ([#510](https://github.com/Heey-Global/verity/issues/510)) ([d9c4217](https://github.com/Heey-Global/verity/commit/d9c4217c8ca5ea445915477d49295a889b7ee043))
* **workspace:** use shared Google OAuth client ([#515](https://github.com/Heey-Global/verity/issues/515)) ([3f16de1](https://github.com/Heey-Global/verity/commit/3f16de1c80543c75d4e5b48fde0add8e81214b7e))

## [1.33.0](https://github.com/Heey-Global/verity/compare/mobile-v1.32.0...mobile-v1.33.0) (2026-09-17)


### Features

* **opencode:** discover provider models automatically ([#423](https://github.com/Heey-Global/verity/issues/423)) ([2652974](https://github.com/Heey-Global/verity/commit/2652974c14de601cb907630c471d1491dd6d7d2d))


### Bug Fixes

* **mobile:** restore sealed store unlock route ([#419](https://github.com/Heey-Global/verity/issues/419)) ([1ae9954](https://github.com/Heey-Global/verity/commit/1ae99540b48c6e406341dff6c587882bb162ec16))
* **mobile:** retry trusted CLI after secret unlock ([#424](https://github.com/Heey-Global/verity/issues/424)) ([a848b27](https://github.com/Heey-Global/verity/commit/a848b27eb1ccbb6fdf8efa862dd82eb684d2ae8a))
* **mobile:** route sealed store directly to unlock ([#421](https://github.com/Heey-Global/verity/issues/421)) ([eb6eec0](https://github.com/Heey-Global/verity/commit/eb6eec0035ff15d177bc3958775228321a362c5f))
* **mobile:** unify quiet settings and onboarding design ([#431](https://github.com/Heey-Global/verity/issues/431)) ([db6eb5f](https://github.com/Heey-Global/verity/commit/db6eb5ff57e9aed23203d604f1da7f402a092c6c))

## [1.32.0](https://github.com/Heey-Global/verity/compare/mobile-v1.31.0...mobile-v1.32.0) (2026-09-17)


### Bug Fixes

* **mobile:** prepare isolated native builds and trial compiler cache ([#408](https://github.com/Heey-Global/verity/issues/408)) ([73dc5ba](https://github.com/Heey-Global/verity/commit/73dc5ba1f9b38073eff26e4674682df33b658bd5))

## [1.31.0](https://github.com/Heey-Global/verity/compare/mobile-v1.30.0...mobile-v1.31.0) (2026-09-16)


### Features

* **attachments:** raise chat and file upload limits ([#361](https://github.com/Heey-Global/verity/issues/361)) ([659397e](https://github.com/Heey-Global/verity/commit/659397ed1c68b917d4593e68dc60dfcd26816faa))
* **mobile:** reorganize settings navigation ([#341](https://github.com/Heey-Global/verity/issues/341)) ([c324673](https://github.com/Heey-Global/verity/commit/c3246735bbe877533eec3062881a3d15952e25da))


### Bug Fixes

* **mobile:** decode pinned text responses as UTF-8 ([#391](https://github.com/Heey-Global/verity/issues/391)) ([22287a9](https://github.com/Heey-Global/verity/commit/22287a967f6354a5f0aa657b25845cce2dd37e06))
* **mobile:** leave onboarding after cold unlock ([#389](https://github.com/Heey-Global/verity/issues/389)) ([3c6c26f](https://github.com/Heey-Global/verity/commit/3c6c26fb4bec6b7248ca3689d287570ec1a827cc))
* **mobile:** restore paired-device access after restart ([#401](https://github.com/Heey-Global/verity/issues/401)) ([d679e34](https://github.com/Heey-Global/verity/commit/d679e340d63a9913297c5319912c393af89ac07f))
* **mobile:** send on Return without a software keyboard ([#397](https://github.com/Heey-Global/verity/issues/397)) ([695a4e2](https://github.com/Heey-Global/verity/commit/695a4e2a65a90564506a6eafa3156da6bf8025d9))
* **onboarding:** move project setup into app ([#325](https://github.com/Heey-Global/verity/issues/325)) ([d05337d](https://github.com/Heey-Global/verity/commit/d05337dd23b604b349012c3ea30ca9d7a35e5f73))
* **setup:** repair runner volume permissions ([#328](https://github.com/Heey-Global/verity/issues/328)) ([1f54f65](https://github.com/Heey-Global/verity/commit/1f54f6579798ce4682df72b424cec29e259fcbad))
* **ui:** keep asynchronous project start in progress ([#380](https://github.com/Heey-Global/verity/issues/380)) ([e27830c](https://github.com/Heey-Global/verity/commit/e27830c235c7ebc86e1f78e78eb486de50c00305))

## [1.30.0](https://github.com/Heey-Global/verity/compare/mobile-v1.29.0...mobile-v1.30.0) (2026-09-14)


### Bug Fixes

* **deps:** update dependency expo-speech-recognition to v57 ([#300](https://github.com/Heey-Global/verity/issues/300)) ([e3c9e59](https://github.com/Heey-Global/verity/commit/e3c9e598f092830d4d1595475ca6346982b0a634))
* **deps:** update dependency react-native-keyboard-controller to v1.22.4 ([#276](https://github.com/Heey-Global/verity/issues/276)) ([7778ae5](https://github.com/Heey-Global/verity/commit/7778ae579f70dd23de209d2a422b240332f0fe7b))
* **deps:** update dependency react-native-nitro-modules to v0.37.1 ([#277](https://github.com/Heey-Global/verity/issues/277)) ([e78d89e](https://github.com/Heey-Global/verity/commit/e78d89e4d3cb2ebc03c76d7214ba4e7b804aef64))
* **deps:** update dependency react-native-screens to ~4.27.0 ([#280](https://github.com/Heey-Global/verity/issues/280)) ([8c27519](https://github.com/Heey-Global/verity/commit/8c27519baa4a1bcbbf3bd8fdf3e6b731614b9b7d))
* **deps:** update dependency react-native-uitextview to v2.7.1 ([#281](https://github.com/Heey-Global/verity/issues/281)) ([29e0c19](https://github.com/Heey-Global/verity/commit/29e0c196ce9e1e2f8f9e36f9e5490fcc00a0ba4c))
* **deps:** update dependency react-native-unistyles to v3.3.0 ([#282](https://github.com/Heey-Global/verity/issues/282)) ([9292149](https://github.com/Heey-Global/verity/commit/929214976bea4e68bcbc7adc408024ecdf216a56))
* **mobile:** clarify signing key setup ([#250](https://github.com/Heey-Global/verity/issues/250)) ([d5b9a1a](https://github.com/Heey-Global/verity/commit/d5b9a1a6696877d056d279b3f68bcb2c3743c7fc))
* **mobile:** guide agent login handoff ([#247](https://github.com/Heey-Global/verity/issues/247)) ([649a1cd](https://github.com/Heey-Global/verity/commit/649a1cd5b1af1f3c99aaba4460651db8aec67d61))
* **mobile:** improve AI provider guidance ([#253](https://github.com/Heey-Global/verity/issues/253)) ([4333f12](https://github.com/Heey-Global/verity/commit/4333f12a8ea38dfe7231e4c596d24854db2be523))

## [1.29.0](https://github.com/Heey-Global/verity/compare/mobile-v1.28.0...mobile-v1.29.0) (2026-09-13)


### Features

* **mcp:** support OAuth connections ([#225](https://github.com/Heey-Global/verity/issues/225)) ([181b277](https://github.com/Heey-Global/verity/commit/181b277eb33371270388e3bc7def4bb417c79821))


### Bug Fixes

* **deps:** update dependency react-native-qrcode-svg to v6.3.24 ([#232](https://github.com/Heey-Global/verity/issues/232)) ([0770303](https://github.com/Heey-Global/verity/commit/0770303c19e3cfbc8e35bf75655c843d6437d71d))
* **mobile:** authorize GitHub HTTPS callbacks ([#227](https://github.com/Heey-Global/verity/issues/227)) ([ae00382](https://github.com/Heey-Global/verity/commit/ae003829defb4ddfb2b7fc389eed13ddc9c7e963))
* **mobile:** let the GitHub authorization sheet actually present ([#223](https://github.com/Heey-Global/verity/issues/223)) ([03d96f3](https://github.com/Heey-Global/verity/commit/03d96f32b1ad3d4434dc0c5175d91d556dc23f06))

## [1.28.0](https://github.com/Heey-Global/verity/compare/mobile-v1.27.0...mobile-v1.28.0) (2026-09-12)


### Bug Fixes

* **deps:** update dependency expo to v57.0.21 ([75cc4f7](https://github.com/Heey-Global/verity/commit/75cc4f77db4635aa2929a1d3e5219c5cd7ef1a7f))
* **mobile:** report an authorization sheet that never opened ([cfacc9c](https://github.com/Heey-Global/verity/commit/cfacc9cf2cd353923f343212bfab7ac39332a0c4))
* **mobile:** stop the GitHub connect button failing silently ([f4df578](https://github.com/Heey-Global/verity/commit/f4df5787b41eef19dca7312217791ad9b3d2b70d))
* **mobile:** surface GitHub authorization startup ([542bea4](https://github.com/Heey-Global/verity/commit/542bea459bae8f63a3632ecce65c4cd6c55c6e27))

## [1.27.0](https://github.com/Heey-Global/verity/compare/mobile-v1.26.0...mobile-v1.27.0) (2026-09-11)


### Features

* **mcp:** add project-scoped HTTP proxy connections ([2d1e270](https://github.com/Heey-Global/verity/commit/2d1e2703118214f313c958064109855d1ac38350))
* **settings:** manage OpenCode centrally ([8aa3d00](https://github.com/Heey-Global/verity/commit/8aa3d00c6cddec9b86c0217a7ef50ea167cd4c66))


### Bug Fixes

* **deps:** update dependency react-native-qrcode-svg to v6.3.23 ([3b62a12](https://github.com/Heey-Global/verity/commit/3b62a126bac681815b0c717e1fe5ebdbefb1aeee))
* **github:** route organization setup through public bridge ([1ce4932](https://github.com/Heey-Global/verity/commit/1ce4932bc11576404d9c4b2231a40cc018673ec5))
* **mcp:** address proxy review findings ([e71215d](https://github.com/Heey-Global/verity/commit/e71215d338ee9bca42fef7e99e96fdca782210c5))
* **mcp:** bound event stream resources ([c3b521a](https://github.com/Heey-Global/verity/commit/c3b521a8c16979c4bb8a5b2389799c07a3c98022))
* **mcp:** enforce connection lifecycle invariants ([f7ae2bc](https://github.com/Heey-Global/verity/commit/f7ae2bcde84c0bc021db289d42d7e97cca248230))
* **mcp:** guard mobile connection refreshes ([2c24afc](https://github.com/Heey-Global/verity/commit/2c24afc7db4913c045d16d1d360dd4157a696923))
* **mcp:** handle proxy and settings races ([1677fd7](https://github.com/Heey-Global/verity/commit/1677fd7a566b431e2d0d9c1679ed246949cd4ab8))
* **mcp:** invalidate stale loads on deletion ([c201234](https://github.com/Heey-Global/verity/commit/c201234ac05b1036ab3eb51d0eb1946786780276))
* **mcp:** preserve failed catalog mutations ([dff59d1](https://github.com/Heey-Global/verity/commit/dff59d1b3cebb348a9aa99bf3430e082a239daa0))
* **mcp:** refresh catalog and normalize streams ([8e806e9](https://github.com/Heey-Global/verity/commit/8e806e91bdcf2f0735cbae533157716a457c24ec))
* **mcp:** serialize mobile connection mutations ([93cf8b2](https://github.com/Heey-Global/verity/commit/93cf8b22edeec34ac1455ccdac8bc0528bbee98e))
* **mobile:** complete GitHub setup in auth session ([7b0082d](https://github.com/Heey-Global/verity/commit/7b0082d59903123a8e4696bfa024e22bf7e2fc50))
* **settings:** preserve secrets across async autosave ([6c1b990](https://github.com/Heey-Global/verity/commit/6c1b9904fc303ae0b17c1721f67758dad68340df))

## [1.26.0](https://github.com/Heey-Global/verity/compare/mobile-v1.25.0...mobile-v1.26.0) (2026-09-10)


### Bug Fixes

* **mobile:** clear stale pairing after reinstall ([9a39aba](https://github.com/Heey-Global/verity/commit/9a39aba9828dae48efd975bf935ecfb0176ac931))

## [1.25.0](https://github.com/Heey-Global/verity/compare/mobile-v1.24.0...mobile-v1.25.0) (2026-09-10)


### Bug Fixes

* **github:** return manifest callbacks through the app ([768e5c0](https://github.com/Heey-Global/verity/commit/768e5c0fe74110ce6de2c752be9d73c61d38f912))
* **website:** harden GitHub App bridge ([9eb6f6c](https://github.com/Heey-Global/verity/commit/9eb6f6cefd3c32c0b9698ef7a4ac5168d00e0050))

## [1.24.0](https://github.com/Heey-Global/verity/compare/mobile-v1.23.0...mobile-v1.24.0) (2026-09-09)


### Bug Fixes

* **mobile:** let pinned servers bypass ATS ([63d6f3c](https://github.com/Heey-Global/verity/commit/63d6f3c2c393cb15cf39f2ee015693440d482fac))

## [1.23.0](https://github.com/Heey-Global/verity/compare/mobile-v1.22.0...mobile-v1.23.0) (2026-09-09)


### Bug Fixes

* **mobile:** trust the pinned server chain on iOS ([e2deb2c](https://github.com/Heey-Global/verity/commit/e2deb2cf924bfea93b00829f4db0b930704e52fd))

## [1.22.0](https://github.com/Heey-Global/verity/compare/mobile-v1.21.0...mobile-v1.22.0) (2026-09-09)


### Bug Fixes

* **deps:** update dependency expo to v57.0.20 ([33bc7a1](https://github.com/Heey-Global/verity/commit/33bc7a11cc23054cfac080006dbbefeea3a1de90))
* **deps:** update dependency react-native-qrcode-svg to v6.3.22 ([6cdf57e](https://github.com/Heey-Global/verity/commit/6cdf57e7527a1fadcfdfaff497b61b1de557ff55))
* **mobile:** anchor the pinned server leaf ([b2a37e1](https://github.com/Heey-Global/verity/commit/b2a37e111ec23f64cdd4668b77f7f301dbdeab57))

## [1.21.0](https://github.com/Heey-Global/verity/compare/mobile-v1.20.0...mobile-v1.21.0) (2026-09-09)


### Bug Fixes

* **mobile:** trust exact server key pins ([6c85273](https://github.com/Heey-Global/verity/commit/6c85273c15f572a268258c430b350bf2536cf6b3))

## [1.20.0](https://github.com/Heey-Global/verity/compare/mobile-v1.19.0...mobile-v1.20.0) (2026-09-08)


### Bug Fixes

* **mobile:** preserve pinned transport errors ([88e25e6](https://github.com/Heey-Global/verity/commit/88e25e6b6a1bf6a062badcd535b7feaf7f1d92f2))
* **mobile:** preserve pinned transport errors ([e2b4b82](https://github.com/Heey-Global/verity/commit/e2b4b82c1e71372973d34d32209c577007814698))

## [1.19.0](https://github.com/Heey-Global/verity/compare/mobile-v1.18.0...mobile-v1.19.0) (2026-09-08)


### Bug Fixes

* **mobile:** expose generic Apple TLS diagnostics ([ff9e636](https://github.com/Heey-Global/verity/commit/ff9e63637391b241d3b4f8b7606b56d48ee62214))
* **mobile:** expose pinned TLS diagnostics ([cee8db5](https://github.com/Heey-Global/verity/commit/cee8db527c8cd42097fa633724186618ec4ae3c2))
* **pairing:** use a local CA certificate chain ([3e6f746](https://github.com/Heey-Global/verity/commit/3e6f7468fe3eb463ff140f50a1389e8c65e4a190))

## [1.18.0](https://github.com/Heey-Global/verity/compare/mobile-v1.17.0...mobile-v1.18.0) (2026-09-08)


### Bug Fixes

* **mobile:** normalize iOS certificate pin keys ([9dba864](https://github.com/Heey-Global/verity/commit/9dba86450a5fda28197d8ee29779c398e2651e5a))

## [1.17.0](https://github.com/Heey-Global/verity/compare/mobile-v1.16.0...mobile-v1.17.0) (2026-09-08)


### Bug Fixes

* **mobile:** trust the pinned self-signed certificate ([89bd742](https://github.com/Heey-Global/verity/commit/89bd742c7e873953e0080a47f56d9f48ee724bf3))
* **mobile:** trust the pinned self-signed certificate ([f6bf01e](https://github.com/Heey-Global/verity/commit/f6bf01efcec0328b4dcea58e3d43ca0f4e4f82a5))

## [1.16.0](https://github.com/Heey-Global/verity/compare/mobile-v1.15.0...mobile-v1.16.0) (2026-09-07)


### Features

* **mobile:** allow pasting installer pairing code ([6661cae](https://github.com/Heey-Global/verity/commit/6661cae8bf36f284debddd6f1c2a572672c37068))
* **mobile:** allow pasting installer pairing code ([51a1296](https://github.com/Heey-Global/verity/commit/51a1296864c51b37ab3621b386840e8eb267d2d8))
* **slides:** edit assigned decks from sessions ([069d84c](https://github.com/Heey-Global/verity/commit/069d84c1af8b49b14d9b452a5d5f83aeaee9e6d9))
* **slides:** edit assigned decks from sessions ([17e9db2](https://github.com/Heey-Global/verity/commit/17e9db2c36dcfc5cbb08ca548d1e0aec60481ae6))


### Bug Fixes

* **mobile:** handle pinned TLS pairing challenges ([5e64a80](https://github.com/Heey-Global/verity/commit/5e64a80a55ac0a9c481bb111e51c9761c067a083))
* **onboarding:** align and separate pairing steps ([e2eedf7](https://github.com/Heey-Global/verity/commit/e2eedf74b2c34d8a5278810102889392aa29a6f6))
* **onboarding:** align and separate pairing steps ([9b0a82a](https://github.com/Heey-Global/verity/commit/9b0a82a605b639216f0da229ec05990be9fd2ba0))

## [1.15.0](https://github.com/Heey-Global/verity/compare/mobile-v1.14.0...mobile-v1.15.0) (2026-09-02)


### Features

* **pairing:** add secure device onboarding ([6c89bb0](https://github.com/Heey-Global/verity/commit/6c89bb0b32c4c05db79704135191cccbbb7df98f))
* **pairing:** add secure device onboarding ([86efbf4](https://github.com/Heey-Global/verity/commit/86efbf46d674e04a0f8476b7c0378b1be29f3738))


### Bug Fixes

* **auth:** ignore legacy token cleanup failures ([64faa59](https://github.com/Heey-Global/verity/commit/64faa59e425a341ae362a07e1a15aee355e7ad5b))
* **pairing:** bind enrollment retries to clients ([0dd1ffd](https://github.com/Heey-Global/verity/commit/0dd1ffd1e6a7ce9020d76dc2f7f5b5dc8b8faa7e))
* **pairing:** hide expired invitations ([c2c6eda](https://github.com/Heey-Global/verity/commit/c2c6eda23c5f86e00f9e2e25ea62e8089a49bb6c))
* **pairing:** latch duplicate QR scans ([106e83c](https://github.com/Heey-Global/verity/commit/106e83c1bfddce810771bfe5a77de2e069c11278))
* **pairing:** preserve recoverable enrollment state ([bbb3e81](https://github.com/Heey-Global/verity/commit/bbb3e816dc14cdb5d5767b4e1e01485191bde1f0))
* **pairing:** recover enrollment across restarts ([57014e5](https://github.com/Heey-Global/verity/commit/57014e55ff76cd0c3a2cf7de65fc063422538f1a))
* **pairing:** require durable device credentials ([9a1fe1a](https://github.com/Heey-Global/verity/commit/9a1fe1a144129ee315f3f3df333ae0bc8d8cf2cd))

## [1.14.0](https://github.com/Heey-Global/verity/compare/mobile-v1.13.0...mobile-v1.14.0) (2026-09-02)


### Bug Fixes

* **release:** target Verity App Store record ([#29](https://github.com/Heey-Global/verity/issues/29)) ([73f2d43](https://github.com/Heey-Global/verity/commit/73f2d43162cc39bb86deb639b21ef0dbcff5ab28))

## [1.13.0](https://github.com/Heey-Global/verity/compare/mobile-v1.12.0...mobile-v1.13.0) (2026-08-31)


### Features

* port source update a417cd4 ([20eb25b](https://github.com/Heey-Global/verity/commit/20eb25b89a9f5e2bba35fd5d8c7fa5aa8bcda0ce))
* port source update a417cd4 ([eb4029a](https://github.com/Heey-Global/verity/commit/eb4029a09a5d867fd70f062714dee211ad6e42c8))

## [1.12.0](https://github.com/Heey-Global/verity/compare/mobile-v1.11.0...mobile-v1.12.0) (2026-08-31)


### Features

* import Verity public source snapshot ([b6df3cd](https://github.com/Heey-Global/verity/commit/b6df3cdc1ff9f298de8cf04277aad9e2d9644ce3))
* publish Verity public source snapshot ([eb54199](https://github.com/Heey-Global/verity/commit/eb541995dae084c04d97b7eb1c050855a611c823))


### Bug Fixes

* harden imported Verity source snapshot ([d2868bb](https://github.com/Heey-Global/verity/commit/d2868bb6396cb2ba4923a1db60f957db10efb603))

## Mobile changelog

Public Verity mobile release history starts with this repository. Earlier
private development history is intentionally not published.
