# Changelog

## [0.18.1](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.18.0...job-hunter-v0.18.1) (2027-01-02)


### Bug Fixes

* **freshness:** expire closed Workday jobs ([#320](https://github.com/jdelgadoperez/job-hunter/issues/320)) ([70c579b](https://github.com/jdelgadoperez/job-hunter/commit/70c579ba77feac71a32161db5ae092b9ffce511e))
* **scan:** let the hosted description cache save ([#318](https://github.com/jdelgadoperez/job-hunter/issues/318)) ([67b0c4b](https://github.com/jdelgadoperez/job-hunter/commit/67b0c4be468be8bca3b1c04fa8e93edb6ba08104))

## [0.18.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.17.2...job-hunter-v0.18.0) (2026-12-31)


### Features

* **boards:** add your own search links, more default boards and a nonprofit pack ([#311](https://github.com/jdelgadoperez/job-hunter/issues/311)) ([b3bb101](https://github.com/jdelgadoperez/job-hunter/commit/b3bb101911f556648591fc52b07f36faa9a4d99f))
* **discovery:** keep careers-page reads, renders and re-checks polite ([#315](https://github.com/jdelgadoperez/job-hunter/issues/315)) ([746d99b](https://github.com/jdelgadoperez/job-hunter/commit/746d99b20b0ba7b41534ec9493a07da76df0e252))
* **packs:** list employers that hire for nonprofit work ([#317](https://github.com/jdelgadoperez/job-hunter/issues/317)) ([f057f7e](https://github.com/jdelgadoperez/job-hunter/commit/f057f7edcae13dd0040a9f728c3962838dad118b))


### Bug Fixes

* keep the stored job description when a description read fails ([#314](https://github.com/jdelgadoperez/job-hunter/issues/314)) ([f663661](https://github.com/jdelgadoperez/job-hunter/commit/f663661205019d7a3a797193c3bc63159aaba830))
* **scan:** relaunch Chromium when it crashes mid-scan ([#307](https://github.com/jdelgadoperez/job-hunter/issues/307)) ([0e904b2](https://github.com/jdelgadoperez/job-hunter/commit/0e904b22602e37821bc9cc5c0fccfe5e68bb6b76))
* **service:** report a failed macOS service start ([#306](https://github.com/jdelgadoperez/job-hunter/issues/306)) ([d69d184](https://github.com/jdelgadoperez/job-hunter/commit/d69d18474904056e908b8748ca0627c5e68e8ad7)), refs [#278](https://github.com/jdelgadoperez/job-hunter/issues/278)
* **sources:** point the veterinary pack's Vetster entry at BambooHR ([#308](https://github.com/jdelgadoperez/job-hunter/issues/308)) ([b40eb73](https://github.com/jdelgadoperez/job-hunter/commit/b40eb73bb93bb6db33a7256e925855b6fcdfe053)), refs [#226](https://github.com/jdelgadoperez/job-hunter/issues/226)
* **update:** keep npm from blocking updates by rewriting package-lock.json ([#312](https://github.com/jdelgadoperez/job-hunter/issues/312)) ([3942887](https://github.com/jdelgadoperez/job-hunter/commit/39428878d34f2367f8b006f80a72705bb6bf8786)), refs [#297](https://github.com/jdelgadoperez/job-hunter/issues/297)


### Dependencies

* **deps-dev:** bump @vitejs/plugin-react from 6.0.3 to 6.4.0 ([#304](https://github.com/jdelgadoperez/job-hunter/issues/304)) ([3c9ee9b](https://github.com/jdelgadoperez/job-hunter/commit/3c9ee9b4a8d5b1598e75e06f43e85b9c9aab749b))
* **deps:** bump postgres from 3.4.9 to 4.4.0 ([#310](https://github.com/jdelgadoperez/job-hunter/issues/310)) ([f5dfd7f](https://github.com/jdelgadoperez/job-hunter/commit/f5dfd7f2db89dd407b51e2c3b9ab5ab883b0b7a2))

## [0.17.2](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.17.1...job-hunter-v0.17.2) (2026-12-24)


### Bug Fixes

* **deps:** patch vulnerable vite, mammoth and semver ([#296](https://github.com/jdelgadoperez/job-hunter/issues/296)) ([105cb81](https://github.com/jdelgadoperez/job-hunter/commit/105cb81efccae3f96fbd7ce29cfc3d885ff0997b))
* **install:** make fresh installs work on npm 12 ([#294](https://github.com/jdelgadoperez/job-hunter/issues/294)) ([47c6afd](https://github.com/jdelgadoperez/job-hunter/commit/47c6afdb9059a884d6b7344e105d3c8dc66b78fd))
* **rippling:** read boards from Rippling's public API host ([#298](https://github.com/jdelgadoperez/job-hunter/issues/298)) ([197919f](https://github.com/jdelgadoperez/job-hunter/commit/197919f327bb460d8ca612dcf6f3fc8b986e4ce0))
* **scan:** survive a Chromium launch timeout ([#295](https://github.com/jdelgadoperez/job-hunter/issues/295)) ([fce1849](https://github.com/jdelgadoperez/job-hunter/commit/fce184981cab8f08b7ec87e21d5a3f23292f218c)), refs [#275](https://github.com/jdelgadoperez/job-hunter/issues/275)


### Dependencies

* **deps-dev:** bump @testing-library/user-event from 14.6.1 to 14.6.15 ([#291](https://github.com/jdelgadoperez/job-hunter/issues/291)) ([2349dbf](https://github.com/jdelgadoperez/job-hunter/commit/2349dbfafca62cb36466a113c89857930e8a2340))
* **deps:** bump @anthropic-ai/sdk from 0.112.3 to 1.23.0 ([#289](https://github.com/jdelgadoperez/job-hunter/issues/289)) ([dd6a9b1](https://github.com/jdelgadoperez/job-hunter/commit/dd6a9b184ee2a5e0c9a325b8e1e0d908e4d118f7))
* **deps:** bump googleapis/release-please-action ([#290](https://github.com/jdelgadoperez/job-hunter/issues/290)) ([a20e28e](https://github.com/jdelgadoperez/job-hunter/commit/a20e28e99697793556c62513cd0336a7aa923345))

## [0.17.1](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.17.0...job-hunter-v0.17.1) (2026-12-19)


### Dependencies

* **deps-dev:** bump jsdom from 29.1.1 to 31.2.0 ([#281](https://github.com/jdelgadoperez/job-hunter/issues/281)) ([4a6e9b8](https://github.com/jdelgadoperez/job-hunter/commit/4a6e9b8a062bcf88475f568d978c45b2091fb546))
* **deps:** bump @fontsource-variable/geist from 5.3.0 to 5.3.1 ([#282](https://github.com/jdelgadoperez/job-hunter/issues/282)) ([ad37465](https://github.com/jdelgadoperez/job-hunter/commit/ad374654a7c4e3b00834a165dc92d2954d1f4772))
* **deps:** bump googleapis/release-please-action ([#280](https://github.com/jdelgadoperez/job-hunter/issues/280)) ([66bc2e4](https://github.com/jdelgadoperez/job-hunter/commit/66bc2e41f4c6d5866c8e76cf94332f6872a0bb72))
* **deps:** bump node from 25-bookworm-slim to 26-bookworm-slim ([#283](https://github.com/jdelgadoperez/job-hunter/issues/283)) ([0d6c724](https://github.com/jdelgadoperez/job-hunter/commit/0d6c7246dd1b6f961a7dca38ecf516dcb15726b3))

## [0.17.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.16.0...job-hunter-v0.17.0) (2026-12-15)


### Features

* **scan:** record postings per source and warn when a source drops ([#276](https://github.com/jdelgadoperez/job-hunter/issues/276)) ([f6b7b02](https://github.com/jdelgadoperez/job-hunter/commit/f6b7b02cc0aa94e89c83f5eb9a1f06d9f8e5402e))
* **web:** rework the Companies page around the companies table ([#284](https://github.com/jdelgadoperez/job-hunter/issues/284)) ([96b2708](https://github.com/jdelgadoperez/job-hunter/commit/96b2708498933b7408ba1bc536e90e5d9b87e268))

## [0.16.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.15.1...job-hunter-v0.16.0) (2026-12-12)


### Features

* **discovery:** read careers sites through their sitemap and JobPosting data ([#260](https://github.com/jdelgadoperez/job-hunter/issues/260)) ([b33a0a3](https://github.com/jdelgadoperez/job-hunter/commit/b33a0a3e2f729ad18e1a5245637c2fe12af95c65))
* **feeds:** field packs bring job boards read through their sitemap ([#267](https://github.com/jdelgadoperez/job-hunter/issues/267)) ([a93a47a](https://github.com/jdelgadoperez/job-hunter/commit/a93a47af205763efbd54589addac67e45340bc25))
* **matches:** page and sort on the server, keep filters in the URL ([#273](https://github.com/jdelgadoperez/job-hunter/issues/273)) ([23a4f16](https://github.com/jdelgadoperez/job-hunter/commit/23a4f165ae793b5d5f528daee21381acada5a1a4))
* **search-links:** link higher-ed boards from the education pack ([#274](https://github.com/jdelgadoperez/job-hunter/issues/274)) ([5c2a580](https://github.com/jdelgadoperez/job-hunter/commit/5c2a580e710709027c7c89de69b646145b694214))


### Bug Fixes

* **freshness:** expire postings only on evidence; never save a failed deep score ([#261](https://github.com/jdelgadoperez/job-hunter/issues/261)) ([1f39bea](https://github.com/jdelgadoperez/job-hunter/commit/1f39bea0894bb6291963cfa9441fe368e55fd694))
* **identity:** key postings on a canonical job URL, keep scores and state ([#272](https://github.com/jdelgadoperez/job-hunter/issues/272)) ([df4c94c](https://github.com/jdelgadoperez/job-hunter/commit/df4c94cb1d499304fcfff0a0a854a74809d45247))
* **ingestion:** plain-text descriptions, posted dates, per-job feed parsing ([#264](https://github.com/jdelgadoperez/job-hunter/issues/264)) ([5fdeee5](https://github.com/jdelgadoperez/job-hunter/commit/5fdeee5d96860ce78db52959badbf62da84ec63c))
* **web:** dashboard quick wins from the audit ([#265](https://github.com/jdelgadoperez/job-hunter/issues/265)) ([bb751c1](https://github.com/jdelgadoperez/job-hunter/commit/bb751c140dfee6b77fc2347f2c64888fa03aa48a))


### Dependencies

* **deps:** bump googleapis/release-please-action ([#270](https://github.com/jdelgadoperez/job-hunter/issues/270)) ([e7ed04a](https://github.com/jdelgadoperez/job-hunter/commit/e7ed04a6c3dbc7a5a642a7a52bd8afd0d58ae148))
* **deps:** bump hono from 4.13.17 to 5.0.0 ([#271](https://github.com/jdelgadoperez/job-hunter/issues/271)) ([fff2218](https://github.com/jdelgadoperez/job-hunter/commit/fff2218e99a1c07bf27a21ab5a9d71f0a060d410))
* **deps:** bump lucide-react from 1.25.0 to 1.89.0 ([#269](https://github.com/jdelgadoperez/job-hunter/issues/269)) ([d93bdc8](https://github.com/jdelgadoperez/job-hunter/commit/d93bdc8b32d6d753225742165f251df979cf5f97))
* **deps:** bump node from 24-bookworm-slim to 25-bookworm-slim ([#268](https://github.com/jdelgadoperez/job-hunter/issues/268)) ([2177010](https://github.com/jdelgadoperez/job-hunter/commit/2177010a10dee0a2bf35f7bc70a69c2e8831bc0e))

## [0.15.1](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.15.0...job-hunter-v0.15.1) (2026-12-11)


### Bug Fixes

* **feeds:** decode plain-text feed fields once and stop tag-stripping them ([#248](https://github.com/jdelgadoperez/job-hunter/issues/248)) ([deea293](https://github.com/jdelgadoperez/job-hunter/commit/deea29321ba8fa995ef12db4232e715e5c83398d))
* **net:** destroy each request's pinned undici Agent once the hop is done ([#247](https://github.com/jdelgadoperez/job-hunter/issues/247)) ([5ba46e7](https://github.com/jdelgadoperez/job-hunter/commit/5ba46e73761343dfc69baab14c5c1d9962d9f9ce)), closes [#231](https://github.com/jdelgadoperez/job-hunter/issues/231)
* **profile:** seed an empty skill dictionary on startup and warn on 0 skills ([#244](https://github.com/jdelgadoperez/job-hunter/issues/244)) ([d3b136f](https://github.com/jdelgadoperez/job-hunter/commit/d3b136fad4e08ab7c54316c57d334689cb8efd04))
* **scanner:** don't log "schema up to date" after skipping the ledger read ([#249](https://github.com/jdelgadoperez/job-hunter/issues/249)) ([8fb534b](https://github.com/jdelgadoperez/job-hunter/commit/8fb534ba5df7c85c43d58a150ae1ca7e23164e57)), closes [#223](https://github.com/jdelgadoperez/job-hunter/issues/223)
* **smoke:** pass settings to discover() in smoke:scan ([#250](https://github.com/jdelgadoperez/job-hunter/issues/250)) ([5c55d8d](https://github.com/jdelgadoperez/job-hunter/commit/5c55d8d1cea2bb7bd9154a1a51c8b8a5800a33de)), closes [#236](https://github.com/jdelgadoperez/job-hunter/issues/236)

## [0.15.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.14.0...job-hunter-v0.15.0) (2026-12-09)


### Features

* boards to check, prefilled search links for boards we can't read ([#220](https://github.com/jdelgadoperez/job-hunter/issues/220)) ([49561ef](https://github.com/jdelgadoperez/job-hunter/commit/49561ef24ba867d49386b9618dbc2d520a6326ce))
* **dashboard:** one-click update from the update-available banner ([#221](https://github.com/jdelgadoperez/job-hunter/issues/221)) ([99a3775](https://github.com/jdelgadoperez/job-hunter/commit/99a377523efd04e920918bb13c1d91aa178a010a))
* **discovery:** field packs bring employer lists and job feeds ([#216](https://github.com/jdelgadoperez/job-hunter/issues/216)) ([708e231](https://github.com/jdelgadoperez/job-hunter/commit/708e2310fe6443d64be86e97bd9b552068ba2a6e))
* **discovery:** follow careers pages that embed a board we already read ([#241](https://github.com/jdelgadoperez/job-hunter/issues/241)) ([dc904e1](https://github.com/jdelgadoperez/job-hunter/commit/dc904e174466e3b074df95743edf1e39eb30b0c2))
* **discovery:** read Phenom career sites without a browser ([#222](https://github.com/jdelgadoperez/job-hunter/issues/222)) ([8d9d391](https://github.com/jdelgadoperez/job-hunter/commit/8d9d391780230bc2012e143bcdc154a796325b5f))
* **discovery:** read RSS/Atom feeds from niche job boards ([#211](https://github.com/jdelgadoperez/job-hunter/issues/211)) ([0576c23](https://github.com/jdelgadoperez/job-hunter/commit/0576c23cda5c6c3682fd7f84a797a17a0d14756b))
* **matching:** field packs to include or exclude whole skill vocabularies ([#209](https://github.com/jdelgadoperez/job-hunter/issues/209)) ([6bdcc76](https://github.com/jdelgadoperez/job-hunter/commit/6bdcc760814eec30a727dbfff3f6ef6930ce9b50))
* **matching:** flag roles that need a license the user doesn't hold ([#210](https://github.com/jdelgadoperez/job-hunter/issues/210)) ([2b66cdf](https://github.com/jdelgadoperez/job-hunter/commit/2b66cdf8293fcc729a97221a35e52f20dd1fcd05))
* **scanner:** publish the scan worker as a container image ([#203](https://github.com/jdelgadoperez/job-hunter/issues/203)) ([f3b0142](https://github.com/jdelgadoperez/job-hunter/commit/f3b01428b12177c55ad98e41c0ab986c829fe6d1))


### Bug Fixes

* **feeds:** hold off expiry per feed, and only for a bounded outage ([#233](https://github.com/jdelgadoperez/job-hunter/issues/233)) ([8748fc3](https://github.com/jdelgadoperez/job-hunter/commit/8748fc3da131694f830728a90db0bb3c0f28a747))
* **licenses:** don't read software/commercial licensing as a license requirement ([#234](https://github.com/jdelgadoperez/job-hunter/issues/234)) ([18401c2](https://github.com/jdelgadoperez/job-hunter/commit/18401c2220da42f423de1b3e7bb4700c35245af7))
* **net:** pinned DNS lookups no longer fail at random [skip docs] ([#232](https://github.com/jdelgadoperez/job-hunter/issues/232)) ([d746d26](https://github.com/jdelgadoperez/job-hunter/commit/d746d267ee7e42194c98e6f3098ba15d00269197))
* **server:** refuse cross-site write requests to the local API ([#214](https://github.com/jdelgadoperez/job-hunter/issues/214)) ([e6efec6](https://github.com/jdelgadoperez/job-hunter/commit/e6efec6ec771c479859985d2eda0b34e6efa1e89))


### Dependencies

* **deps-dev:** bump @commitlint/cli from 21.2.4 to 21.3.0 ([#239](https://github.com/jdelgadoperez/job-hunter/issues/239)) ([ff05742](https://github.com/jdelgadoperez/job-hunter/commit/ff05742b25b9f6a11c53e828c86d1a01fd0c88b6))
* **deps:** bump amannn/action-semantic-pull-request ([#238](https://github.com/jdelgadoperez/job-hunter/issues/238)) ([2cc435a](https://github.com/jdelgadoperez/job-hunter/commit/2cc435a24677266741c559add5accd7113fd2e2c))
* **deps:** bump p-limit from 7.3.1 to 7.3.3 ([#237](https://github.com/jdelgadoperez/job-hunter/issues/237)) ([e937795](https://github.com/jdelgadoperez/job-hunter/commit/e9377959a33d1e578e8d44767213ff3a1a0ca29e))

## [0.14.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.13.0...job-hunter-v0.14.0) (2026-12-04)


### Features

* **matching:** match product managers and other non-engineering roles ([#201](https://github.com/jdelgadoperez/job-hunter/issues/201)) ([1e9d8b9](https://github.com/jdelgadoperez/job-hunter/commit/1e9d8b9e001a8557b4c66595effac3b945a51835))

## [0.13.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.12.0...job-hunter-v0.13.0) (2026-12-04)


### Features

* **profile:** smarter resume parsing with an optional Claude pass ([#200](https://github.com/jdelgadoperez/job-hunter/issues/200)) ([3a224d4](https://github.com/jdelgadoperez/job-hunter/commit/3a224d42eecb9d6a9eaf16aef32bf06886a82991))


### Bug Fixes

* **scan:** surface scoring and failure-history errors as scan warnings ([#198](https://github.com/jdelgadoperez/job-hunter/issues/198)) ([fb8dbdf](https://github.com/jdelgadoperez/job-hunter/commit/fb8dbdf1e01fb185c628f36402a8a8ee74c11eed))

## [0.12.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.11.1...job-hunter-v0.12.0) (2026-12-03)


### Features

* **matching:** sharpen the offline score and let triage do the filtering ([#194](https://github.com/jdelgadoperez/job-hunter/issues/194)) ([48f7373](https://github.com/jdelgadoperez/job-hunter/commit/48f73732dce6b155733ac92b3d5152935595d137))


### Performance Improvements

* **discovery:** cache Workday job descriptions across scans ([#195](https://github.com/jdelgadoperez/job-hunter/issues/195)) ([991ee65](https://github.com/jdelgadoperez/job-hunter/commit/991ee65f414e12d41d1c2712e052f66380491be8))

## [0.11.1](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.11.0...job-hunter-v0.11.1) (2026-12-03)


### Bug Fixes

* **discovery:** back off on 429s, crawl board types in parallel lanes, tolerate Ashby nulls ([#190](https://github.com/jdelgadoperez/job-hunter/issues/190)) ([ad052d5](https://github.com/jdelgadoperez/job-hunter/commit/ad052d5a0cc23fd4a8a9b197a66f03a682123fda))
* **security:** validate Greenhouse embed slugs, create run logs owner-only ([#193](https://github.com/jdelgadoperez/job-hunter/issues/193)) ([1a62f86](https://github.com/jdelgadoperez/job-hunter/commit/1a62f86dc42a494aec1bb2a0e98afea317134a4a))

## [0.11.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.10.0...job-hunter-v0.11.0) (2026-12-02)


### Features

* **scan:** keep a run log of the last 5 scans ([#188](https://github.com/jdelgadoperez/job-hunter/issues/188)) ([4ccde3c](https://github.com/jdelgadoperez/job-hunter/commit/4ccde3ce8c146e08cc973db411e4307d110f57e2))

## [0.10.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.9.0...job-hunter-v0.10.0) (2026-12-02)


### Features

* **backend:** admin access and submitted companies for the hosted crawl ([#183](https://github.com/jdelgadoperez/job-hunter/issues/183)) ([9abf138](https://github.com/jdelgadoperez/job-hunter/commit/9abf138a915aab6f53811a2b7927bd17ff1a21b3))
* **backend:** optional website on submitted companies for admin logos ([#184](https://github.com/jdelgadoperez/job-hunter/issues/184)) ([9b89d36](https://github.com/jdelgadoperez/job-hunter/commit/9b89d36dac5e0409d2f453614f5a0e419f962b1e))
* **scoring:** default the scorer to Claude Sonnet 5.5 ([#180](https://github.com/jdelgadoperez/job-hunter/issues/180)) ([dfa4d38](https://github.com/jdelgadoperez/job-hunter/commit/dfa4d38e514e5949737118f7fa9fb91e904704df))
* **settings:** scorer model picker, plus readable scan failures in Needs attention ([#181](https://github.com/jdelgadoperez/job-hunter/issues/181)) ([83c2323](https://github.com/jdelgadoperez/job-hunter/commit/83c2323abe352e63b6b7cdce63ec3331c01621db))
* **sources:** run The Muse keyless and keep it out of the hosted feed ([#182](https://github.com/jdelgadoperez/job-hunter/issues/182)) ([0e9fa99](https://github.com/jdelgadoperez/job-hunter/commit/0e9fa998f00b9f583e00c50bd15854bb39a9bb57))
* **web:** redesign the dashboard and add an All companies view ([#178](https://github.com/jdelgadoperez/job-hunter/issues/178)) ([4505e39](https://github.com/jdelgadoperez/job-hunter/commit/4505e39adc6a5ef5211dcac68c4fc5eb92175ef6))


### Dependencies

* **deps-dev:** bump @testing-library/dom from 10.4.1 to 10.4.2 ([#177](https://github.com/jdelgadoperez/job-hunter/issues/177)) ([e45f800](https://github.com/jdelgadoperez/job-hunter/commit/e45f80095e1baa08063f3ce642da6d1e6b5adf8b))
* **deps-dev:** bump tailwindcss from 4.3.2 to 4.3.5 ([#176](https://github.com/jdelgadoperez/job-hunter/issues/176)) ([51dcec8](https://github.com/jdelgadoperez/job-hunter/commit/51dcec8898f064539b2f693dd05b86ec65b8c771))
* **deps:** bump amannn/action-semantic-pull-request ([#175](https://github.com/jdelgadoperez/job-hunter/issues/175)) ([8e94ab3](https://github.com/jdelgadoperez/job-hunter/commit/8e94ab31f73433fe87ba26b91b547cb7f49e5041))

## [0.9.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.8.0...job-hunter-v0.9.0) (2026-11-21)


### Features

* **applications:** track job applications and their documents (fold in jt + job-hunt) ([#169](https://github.com/jdelgadoperez/job-hunter/issues/169)) ([4509795](https://github.com/jdelgadoperez/job-hunter/commit/4509795bb0a1ef90263f81ad2fb9611454e5f9bf))


### Bug Fixes

* **service:** ignore exported CDPATH when resolving the repo dir ([#167](https://github.com/jdelgadoperez/job-hunter/issues/167)) ([7e58d94](https://github.com/jdelgadoperez/job-hunter/commit/7e58d945ceea1f79506449c3c8b91827701f2b05))

## [0.8.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.7.0...job-hunter-v0.8.0) (2026-11-11)


### Features

* **backend:** prune long-expired postings, lock down rls_auto_enable, fix audit vulns ([#165](https://github.com/jdelgadoperez/job-hunter/issues/165)) ([977f79f](https://github.com/jdelgadoperez/job-hunter/commit/977f79f381adc3c9d7f7a239f389a94f2f992600))

## [0.7.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.6.1...job-hunter-v0.7.0) (2026-09-18)


### Features

* add a Ko-fi link so the project can be supported ([#163](https://github.com/jdelgadoperez/job-hunter/issues/163)) ([ed3e873](https://github.com/jdelgadoperez/job-hunter/commit/ed3e873c96476d2ae4689f5449c4c2b9b8260bfe))
* **discovery:** name-derived ATS resolver + unscrapable diagnostic ([#162](https://github.com/jdelgadoperez/job-hunter/issues/162)) ([ebd7286](https://github.com/jdelgadoperez/job-hunter/commit/ebd7286acd18e8079e60a3d9b58529425787685c))


### Bug Fixes

* **net:** stop a failed route.fetch from crashing the whole scan ([#160](https://github.com/jdelgadoperez/job-hunter/issues/160)) ([2229f55](https://github.com/jdelgadoperez/job-hunter/commit/2229f556d4777a19c64e272f324362519947f829))

## [0.6.1](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.6.0...job-hunter-v0.6.1) (2026-07-13)


### Bug Fixes

* **cli:** job-hunter command fails on Windows with ERR_UNSUPPORTED_ESM_URL_SCHEME ([#146](https://github.com/jdelgadoperez/job-hunter/issues/146)) ([247a6df](https://github.com/jdelgadoperez/job-hunter/commit/247a6dfcb10787cbb5ab13fd0b6d649cfd34ab3b))

## [0.6.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.5.0...job-hunter-v0.6.0) (2026-07-12)


### Features

* **cli:** graceful SIGINT/SIGTERM handling for serve & scan (C1) ([#143](https://github.com/jdelgadoperez/job-hunter/issues/143)) ([81f0d76](https://github.com/jdelgadoperez/job-hunter/commit/81f0d767a0b6f115f42e50270edc21eba42d51e7))
* **cli:** output & observability — --json, --verbose/DEBUG, stderr discipline (PR B) ([#142](https://github.com/jdelgadoperez/job-hunter/issues/142)) ([6e42947](https://github.com/jdelgadoperez/job-hunter/commit/6e4294755c0d97f86bf1c90c2af5e8658d593fe7))

## [0.5.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.4.1...job-hunter-v0.5.0) (2026-07-11)


### Features

* **backend:** versioned Postgres migrations (supabase/migrations + CI apply + worker schema guard) ([#99](https://github.com/jdelgadoperez/job-hunter/issues/99)) ([ae535dd](https://github.com/jdelgadoperez/job-hunter/commit/ae535dd1f3a83640b96ba432ae9ba53b7442cd8d))
* **cli:** CLI best-practices quick wins (PR A) — engines, aliases, bug-report, injection-audit test ([#139](https://github.com/jdelgadoperez/job-hunter/issues/139)) ([bef1841](https://github.com/jdelgadoperez/job-hunter/commit/bef1841a7ad83bb3c3bd90ebc2adda63c8590fc0))

## [0.4.1](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.4.0...job-hunter-v0.4.1) (2026-07-10)


### Bug Fixes

* **web:** confirm before Mark applied overwrites a saved posting ([#138](https://github.com/jdelgadoperez/job-hunter/issues/138)) ([793a4d5](https://github.com/jdelgadoperez/job-hunter/commit/793a4d5213157d55accc49b9dcd4362d2742864e))
* **web:** split confirmed vs unknown-location count in Matches ([#136](https://github.com/jdelgadoperez/job-hunter/issues/136)) ([aac565c](https://github.com/jdelgadoperez/job-hunter/commit/aac565c09ddc2a2c0f59a8928dad66c6676c5ccf))

## [0.4.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.3.1...job-hunter-v0.4.0) (2026-07-09)


### Features

* **installer:** auto-install Node LTS when missing or too old ([#128](https://github.com/jdelgadoperez/job-hunter/issues/128)) ([c4ff100](https://github.com/jdelgadoperez/job-hunter/commit/c4ff100bdd3b7c27173274a7e6e89bbe97e9576b))


### Bug Fixes

* **web:** add clear-filters control to Matches view ([#134](https://github.com/jdelgadoperez/job-hunter/issues/134)) ([dbbe241](https://github.com/jdelgadoperez/job-hunter/commit/dbbe2418a528f96137f4e5b2a2ccd503a73a8a84))
* **web:** paginate the Matches list instead of rendering every card ([#135](https://github.com/jdelgadoperez/job-hunter/issues/135)) ([e12617d](https://github.com/jdelgadoperez/job-hunter/commit/e12617d61d6fcc1bff54ab4410b8e916773f22e2))

## [0.3.1](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.3.0...job-hunter-v0.3.1) (2026-07-08)


### Bug Fixes

* **net:** stop waiting on networkidle for the whole render timeout ([#126](https://github.com/jdelgadoperez/job-hunter/issues/126)) ([35b7010](https://github.com/jdelgadoperez/job-hunter/commit/35b7010034c0628d21c0af9b51c54a21eed0729b))
* scan-worker crash and its silently-green CI report ([#124](https://github.com/jdelgadoperez/job-hunter/issues/124)) ([f4794a9](https://github.com/jdelgadoperez/job-hunter/commit/f4794a9144146f13f94fa1a870c3ca4ada311ccb))

## [0.3.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.2.1...job-hunter-v0.3.0) (2026-07-07)


### Features

* **web:** show scan kind and last-run time on the Home "Last scan" card ([#121](https://github.com/jdelgadoperez/job-hunter/issues/121)) ([d66abb3](https://github.com/jdelgadoperez/job-hunter/commit/d66abb3dfabda3504b02ebf236c48cbd605e0393))

## [0.2.1](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.2.0...job-hunter-v0.2.1) (2026-07-07)


### Bug Fixes

* **web:** correct update-banner copy and reuse service-restart in update scripts ([#119](https://github.com/jdelgadoperez/job-hunter/issues/119)) ([8754861](https://github.com/jdelgadoperez/job-hunter/commit/8754861a924dd43cf8ceb484ebc98c5b3d6b2915))

## [0.2.0](https://github.com/jdelgadoperez/job-hunter/compare/job-hunter-v0.1.0...job-hunter-v0.2.0) (2026-07-07)


### Features

* **backend:** add Postgres schema and Supabase RLS for the shared feed ([#51](https://github.com/jdelgadoperez/job-hunter/issues/51)) ([3c62890](https://github.com/jdelgadoperez/job-hunter/commit/3c62890cab135c3680ee4e0d6899e58f2b059582))
* **backend:** add the scheduled scanner worker entrypoint ([#56](https://github.com/jdelgadoperez/job-hunter/issues/56)) ([41c34ad](https://github.com/jdelgadoperez/job-hunter/commit/41c34add5611eeec7cabb857048d14e7d523951d))
* **backend:** PostgresScanStore implementing the ScanStore seam ([#52](https://github.com/jdelgadoperez/job-hunter/issues/52)) ([77354fe](https://github.com/jdelgadoperez/job-hunter/commit/77354fe52e505427952d55df6b6f6d165de5032f))
* background scan jobs with live status + scheduled refresh ([#12](https://github.com/jdelgadoperez/job-hunter/issues/12)) ([1e02642](https://github.com/jdelgadoperez/job-hunter/commit/1e02642e8b13d9e3d3c9aaf83393ccbc25a38f2f))
* **cli:** add `service restart` lifecycle action ([#111](https://github.com/jdelgadoperez/job-hunter/issues/111)) ([62d9a2c](https://github.com/jdelgadoperez/job-hunter/commit/62d9a2c545f9e7164cf47292440f49ab82297570))
* **cli:** add a `service` command for the background dashboard service ([#103](https://github.com/jdelgadoperez/job-hunter/issues/103)) ([9221026](https://github.com/jdelgadoperez/job-hunter/commit/922102669d8bdeebf1dc6c9508f46a337f19ada5))
* **cli:** add an optional `job-hunter` command on PATH ([#104](https://github.com/jdelgadoperez/job-hunter/issues/104)) ([2044b6a](https://github.com/jdelgadoperez/job-hunter/commit/2044b6a8f68e9ed7f8c393f5150f9f23c8e66089))
* cross-store companyId relational key + --retry-failed feed scoping ([#88](https://github.com/jdelgadoperez/job-hunter/issues/88)) ([53c3861](https://github.com/jdelgadoperez/job-hunter/commit/53c38616ee4db8bdbfda6452880e2ef479046d1a))
* deep-score with Claude from the dashboard ([#81](https://github.com/jdelgadoperez/job-hunter/issues/81)) ([b81470f](https://github.com/jdelgadoperez/job-hunter/commit/b81470f4c0bd923c240831f136aea008a3a2f893))
* **discovery:** add a remote PostingFeed client (PostgREST) ([#53](https://github.com/jdelgadoperez/job-hunter/issues/53)) ([3646f56](https://github.com/jdelgadoperez/job-hunter/commit/3646f563c582bf855b0939a1761963c8a7c14ad7))
* **discovery:** add a Rippling ATS connector ([#35](https://github.com/jdelgadoperez/job-hunter/issues/35)) ([3cad1ac](https://github.com/jdelgadoperez/job-hunter/commit/3cad1ac49220ac5d27d67eb07415356073ec9a0b))
* **discovery:** add a Workday ATS connector (72 directory companies) ([#31](https://github.com/jdelgadoperez/job-hunter/issues/31)) ([f35d345](https://github.com/jdelgadoperez/job-hunter/commit/f35d345a933c4844cd5b0e438345cf836bfbda04))
* **discovery:** add BambooHR, UKG, and Breezy ATS connectors ([#38](https://github.com/jdelgadoperez/job-hunter/issues/38)) ([cc041be](https://github.com/jdelgadoperez/job-hunter/commit/cc041beab7bd31b11c4911c24cad6d13d0f08297))
* **discovery:** add Recruitee and SmartRecruiters ATS connectors ([#37](https://github.com/jdelgadoperez/job-hunter/issues/37)) ([e0f2336](https://github.com/jdelgadoperez/job-hunter/commit/e0f2336681436867f73ff7c814f4ff0d72b2df1a))
* **discovery:** expandable lead sources (framework + Remotive + Workable) ([#47](https://github.com/jdelgadoperez/job-hunter/issues/47)) ([baffb3a](https://github.com/jdelgadoperez/job-hunter/commit/baffb3a97265e89309213a003c32f267df8f1c06))
* **discovery:** fetch full Workday job descriptions ([#33](https://github.com/jdelgadoperez/job-hunter/issues/33)) ([528a171](https://github.com/jdelgadoperez/job-hunter/commit/528a17158add02bed3e092a27cb16abeeec8050c))
* **discovery:** show the board host in per-company scan progress ([#74](https://github.com/jdelgadoperez/job-hunter/issues/74)) ([739b863](https://github.com/jdelgadoperez/job-hunter/commit/739b863d625311f694fb94aaeca615cd42e76a1a))
* **discovery:** size the ATS-behind-custom-domains opportunity ([#39](https://github.com/jdelgadoperez/job-hunter/issues/39)) ([#40](https://github.com/jdelgadoperez/job-hunter/issues/40)) ([e505c48](https://github.com/jdelgadoperez/job-hunter/commit/e505c488c80e73bd87e4cb716bf61b727f7d0c23))
* edit skills in the UI, broaden the default dictionary, default min score 50 ([#14](https://github.com/jdelgadoperez/job-hunter/issues/14)) ([ab136bc](https://github.com/jdelgadoperez/job-hunter/commit/ab136bcbb287a1fb853983d0b1ff4fcd82812300))
* filter matches by remote and country ([#76](https://github.com/jdelgadoperez/job-hunter/issues/76) A+B) ([#78](https://github.com/jdelgadoperez/job-hunter/issues/78)) ([d9081a4](https://github.com/jdelgadoperez/job-hunter/commit/d9081a44369bc1cd5b9e0b5e3d8baf511071ba0c))
* incremental scans — directory diff + posting expiry ([#17](https://github.com/jdelgadoperez/job-hunter/issues/17)) ([f773b96](https://github.com/jdelgadoperez/job-hunter/commit/f773b9679368aa7c928eabcbbae466a9638db299))
* local web server — job-hunter serve (Plan 5) ([#10](https://github.com/jdelgadoperez/job-hunter/issues/10)) ([42e6cd5](https://github.com/jdelgadoperez/job-hunter/commit/42e6cd51b0fb0e4feb98fd6d7346fba335e8aec4))
* **location:** home-country deep-score gate + Ashby hybrid fix ([#93](https://github.com/jdelgadoperez/job-hunter/issues/93)) ([2eb734a](https://github.com/jdelgadoperez/job-hunter/commit/2eb734aa52701cedfbd5e2f689213d9eea1fc372))
* mark a posting as applied so it stops resurfacing ([#63](https://github.com/jdelgadoperez/job-hunter/issues/63)) ([#79](https://github.com/jdelgadoperez/job-hunter/issues/79)) ([4d6b211](https://github.com/jdelgadoperez/job-hunter/commit/4d6b2115a4a6e66e4cf31e1440bcb36a73848f27))
* **matches:** add company research links to match cards ([#86](https://github.com/jdelgadoperez/job-hunter/issues/86)) ([109a796](https://github.com/jdelgadoperez/job-hunter/commit/109a79640535a01438138682f901e8435370e2d7))
* **matches:** add free-text search filter to the matches page ([#85](https://github.com/jdelgadoperez/job-hunter/issues/85)) ([f7a5670](https://github.com/jdelgadoperez/job-hunter/commit/f7a56706dbf2e9e1ea488b8b706d1910a31f0124))
* per-posting liveness re-checks + UI/UX & accessibility pass ([#20](https://github.com/jdelgadoperez/job-hunter/issues/20)) ([5e9bdff](https://github.com/jdelgadoperez/job-hunter/commit/5e9bdff489f48a3061976dba86a9e7a8a0537dab))
* pin the company directory to the community Airtable (remove as config) ([#13](https://github.com/jdelgadoperez/job-hunter/issues/13)) ([4da77e0](https://github.com/jdelgadoperez/job-hunter/commit/4da77e05c14816de93bca16bf8655d08b2d7ecca))
* React dashboard served by the local server (Plan 6) ([#11](https://github.com/jdelgadoperez/job-hunter/issues/11)) ([fcc8de3](https://github.com/jdelgadoperez/job-hunter/commit/fcc8de3a8428eafec9da33c9960333d81bac2d67))
* refined styling — web light/dark mode + top-tier CLI (color & help) ([#21](https://github.com/jdelgadoperez/job-hunter/issues/21)) ([8d7621f](https://github.com/jdelgadoperez/job-hunter/commit/8d7621fba6e3ec93d68aee367e3d2d1c112e58f2))
* run the dashboard as a background service (macOS + Windows) ([#77](https://github.com/jdelgadoperez/job-hunter/issues/77)) ([b7721a4](https://github.com/jdelgadoperez/job-hunter/commit/b7721a4d528ff27862036dfab2e50afa2d59b33f))
* save/dismiss matches + richer directory-diff & expired surfacing ([#19](https://github.com/jdelgadoperez/job-hunter/issues/19)) ([8c4632a](https://github.com/jdelgadoperez/job-hunter/commit/8c4632a8817a9b86d13109c5c6b02f219791b6d4))
* **scan:** hybrid remote mode — pull the shared feed + crawl tracked companies ([#55](https://github.com/jdelgadoperez/job-hunter/issues/55)) ([89676b0](https://github.com/jdelgadoperez/job-hunter/commit/89676b0f61e018e9bb532a9b10fa99554337255c))
* **scan:** incremental scan with configurable freshness ([#94](https://github.com/jdelgadoperez/job-hunter/issues/94)) ([8702548](https://github.com/jdelgadoperez/job-hunter/commit/87025486711da7edd57b38359082fc78d79a807b))
* **scan:** skip un-scrapable hosts + directory analysis + setup/install fixes ([#30](https://github.com/jdelgadoperez/job-hunter/issues/30)) ([9e0c4b7](https://github.com/jdelgadoperez/job-hunter/commit/9e0c4b71b14e2a232c68a7a5786fbc06de3a7cd4))
* **score:** live deep-score progress, re-score toggle, cap-order fix, Sonnet 5 default ([#91](https://github.com/jdelgadoperez/job-hunter/issues/91)) ([24cba99](https://github.com/jdelgadoperez/job-hunter/commit/24cba9949c0c755281fdee9d1f4bfdb4bb680d01))
* **score:** surface prompt-cache read/write split on the dashboard path ([#97](https://github.com/jdelgadoperez/job-hunter/issues/97)) ([3c40fb1](https://github.com/jdelgadoperez/job-hunter/commit/3c40fb13dde263b15a7deafda439467c17345278))
* skill type-ahead, track companies from the UI, richer scan progress ([#15](https://github.com/jdelgadoperez/job-hunter/issues/15)) ([ac25b91](https://github.com/jdelgadoperez/job-hunter/commit/ac25b915a8d641f6a634c073585764c414384859))
* smart follow-up scanning for warned companies ([#87](https://github.com/jdelgadoperez/job-hunter/issues/87)) ([dc75e83](https://github.com/jdelgadoperez/job-hunter/commit/dc75e83bda525f6bd8206ee8432d062be3d80db3))
* smooth updates — update script + "update available" nudge ([#18](https://github.com/jdelgadoperez/job-hunter/issues/18)) ([ea62938](https://github.com/jdelgadoperez/job-hunter/commit/ea629388a2bdc8878aeb90e3c19d9d6c5927a0e9))
* split scan into free scan + budget-safe score (heuristic-gated batch LLM) ([#46](https://github.com/jdelgadoperez/job-hunter/issues/46)) ([5641646](https://github.com/jdelgadoperez/job-hunter/commit/56416462f3411f488e0094fb703bdbfbcf20bb40))
* The Muse lead source + concurrent deep scoring ([#48](https://github.com/jdelgadoperez/job-hunter/issues/48)) ([67fd5c6](https://github.com/jdelgadoperez/job-hunter/commit/67fd5c63806d11cb0ddce390730b9e11bcb206ec))
* **web:** add favicons and web app manifest ([abb98e3](https://github.com/jdelgadoperez/job-hunter/commit/abb98e30b071bb0390869b4eef9ac849a34159c3))
* **web:** surface un-scrapable directory companies for manual review ([#32](https://github.com/jdelgadoperez/job-hunter/issues/32)) ([21d8c4c](https://github.com/jdelgadoperez/job-hunter/commit/21d8c4c26d3ec523aa6d371495762aff0a10af14))
* **web:** tune manifest colors to the dark theme canvas ([a207781](https://github.com/jdelgadoperez/job-hunter/commit/a2077814e5d8d61affac9ac003b735734cfa69a4))


### Bug Fixes

* 15 full-app review findings (deep-score gate, Postgres parity, SSRF tests, a11y, CLI, UX) ([#95](https://github.com/jdelgadoperez/job-hunter/issues/95)) ([2fe1e70](https://github.com/jdelgadoperez/job-hunter/commit/2fe1e7024cb081e652d1af9aebba6d1db279a75e))
* 5 must-fix findings from the full-app review (crawl budget, SSRF pin+redirect, crashed-scan expiry, dashboard errors) ([#100](https://github.com/jdelgadoperez/job-hunter/issues/100)) ([fde6753](https://github.com/jdelgadoperez/job-hunter/commit/fde675359f55d61b5985b8a9f8eb18975dd7cfb4))
* address six-agent UI/UX + code review findings ([#80](https://github.com/jdelgadoperez/job-hunter/issues/80)) ([310a466](https://github.com/jdelgadoperez/job-hunter/commit/310a46670e951ebd74cffb531551a79c8211ec66))
* **cli:** make `service restart` delegate to stop + start scripts ([#112](https://github.com/jdelgadoperez/job-hunter/issues/112)) ([64a0cb1](https://github.com/jdelgadoperez/job-hunter/commit/64a0cb1032a344f136600e5f847dd5fc6bd67c7c))
* **cli:** redraw the help banner bow (was facing backwards) ([#27](https://github.com/jdelgadoperez/job-hunter/issues/27)) ([7143ecc](https://github.com/jdelgadoperez/job-hunter/commit/7143ecc42570a3b66e4dbb6fc0cabe71697bc070))
* companies.id must be a non-unique index (serve crash on migrate) ([#90](https://github.com/jdelgadoperez/job-hunter/issues/90)) ([6d666bf](https://github.com/jdelgadoperez/job-hunter/commit/6d666bfa2e0e89b2cfb1ac80788d8504a28b6fd0))
* **discovery:** harden + self-diagnose the Airtable directory read ([#28](https://github.com/jdelgadoperez/job-hunter/issues/28)) ([a242995](https://github.com/jdelgadoperez/job-hunter/commit/a2429955edadd220100499918b97969986447309))
* **discovery:** repair the Airtable directory read (0 → 1,129 companies) ([#29](https://github.com/jdelgadoperez/job-hunter/issues/29)) ([9d493f4](https://github.com/jdelgadoperez/job-hunter/commit/9d493f49c0c04bb7a14493cdf344cd064de1e0bc))
* **location:** recognize explicit country signals + backfill posting country ([#92](https://github.com/jdelgadoperez/job-hunter/issues/92)) ([cea0b34](https://github.com/jdelgadoperez/job-hunter/commit/cea0b340b86d830355d83eedfee09a9f5850d633))
* **net:** SSRF guard — block discovery fetches to non-public addresses ([#25](https://github.com/jdelgadoperez/job-hunter/issues/25)) ([f356a03](https://github.com/jdelgadoperez/job-hunter/commit/f356a031c6e35379734492dfdb8c08939c9ccc99))
* normalize careers URLs and skill names before storage ([#83](https://github.com/jdelgadoperez/job-hunter/issues/83)) ([88ac788](https://github.com/jdelgadoperez/job-hunter/commit/88ac7885fbed05a60f6fcc32b51e4cae8b573a20))
* reliable browser step — one-command dev, scan logs, timeouts, setup warm-up ([#16](https://github.com/jdelgadoperez/job-hunter/issues/16)) ([adb1190](https://github.com/jdelgadoperez/job-hunter/commit/adb11906ebb55c632e1dc04ebe9e1ac6faca7fa5))
* **server:** bind dashboard to loopback + reject non-loopback Host headers ([#23](https://github.com/jdelgadoperez/job-hunter/issues/23)) ([5e39c88](https://github.com/jdelgadoperez/job-hunter/commit/5e39c88fbd3a29e257d24b1bf95098917c031962))
* **service:** point background-service scripts at the new default port 48373 ([#102](https://github.com/jdelgadoperez/job-hunter/issues/102)) ([89d352a](https://github.com/jdelgadoperez/job-hunter/commit/89d352ac932b45c13f681971fee7e3734f429202))
* **web:** link The Muse hint to the developer API page, not the homepage ([f065546](https://github.com/jdelgadoperez/job-hunter/commit/f065546fcccc90cc6aa59de858ed142643d3eeee))
* **worker:** budget the crawl so scan-worker never overruns its job timeout ([#96](https://github.com/jdelgadoperez/job-hunter/issues/96)) ([10e1e27](https://github.com/jdelgadoperez/job-hunter/commit/10e1e27a9672d68f913c40bb3be7ee0142fd7a0d))
* **worker:** self-heal Postgres schema drift on startup ([#98](https://github.com/jdelgadoperez/job-hunter/issues/98)) ([f274cf5](https://github.com/jdelgadoperez/job-hunter/commit/f274cf5090321cafd5a4c211396b021df62b4657))


### Performance Improvements

* **backend:** bulk-upsert postings in the Postgres scan store ([#61](https://github.com/jdelgadoperez/job-hunter/issues/61)) ([565b251](https://github.com/jdelgadoperez/job-hunter/commit/565b251a9f56246d54a84ea64ac116512acad98e))
* **scan:** concurrent posting scoring + add .nvmrc (Node 24) ([#26](https://github.com/jdelgadoperez/job-hunter/issues/26)) ([3f47551](https://github.com/jdelgadoperez/job-hunter/commit/3f47551a1b599a897021ba48a6b563edd47ce4f9))
