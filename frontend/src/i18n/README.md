# Translations (#330)

The UI is translated with [react-i18next](https://react.i18next.com/). English is the source:
every string lives in `locales/en/<namespace>.json`, and `npm run typecheck` checks every
`t("…")` against those files. The other languages (`it`, `de`, `fr`, `es`, `pt` = Brazilian Portuguese, `zh-Hans` = Simplified
Chinese, `ja` = Japanese) mirror the same files; a key they lack shows the English text.

## Writing UI text

- No literal UI text in components or in the helpers that build it: `const { t } = useTranslation("hosts")`
  in a component, `i18n.t("hosts:…")` (from `@/i18n`) in plain code.
- One namespace per area (`resources.ts`); words used everywhere are in `common`
  (`t("common:actions.save")`). Keys are camelCase, nested by component or section.
- Interpolate, never concatenate: `t("detail.cabledTo", { peer })` with `"Cabled to {{peer}}"`.
- Counts use i18next plurals: `t("common:counts.hosts", { count })` with `hosts_one` / `hosts_other`
  (each language adds the forms it needs). Never build a plural by adding an `s`.
- A sentence with markup inside (a mono span, a link) is one `<Trans>` with components, not pieces.
  Never name a component after a void HTML element (`link`, `br`, `img`, `input`, …): the parser closes
  it at once and the text falls outside it (#366) — a link is `<anchor>`. `scripts/check-i18n-tags.mjs`
  (run by `npm run build`) fails on one.
- Numbers and dates: `n.toLocaleString(locale())`, `new Intl.DateTimeFormat(locale(), …)` — `locale()` from `@/i18n`.
- Not translated: identifiers and recorded data (hostnames, CIDRs, MACs, names the user typed), the
  API's `detail` messages (the SPA translates the error `code` instead, `api/client.ts`), and the terms in the glossary marked "as is".

## Adding a language

1. Add its code to `LANGUAGES` / `LANGUAGE_NAMES` in `index.ts` and to `UI_LANGUAGES` in `backend/models.py`.
2. Copy `locales/en/` to `locales/<code>/` and translate the values (never the keys, never `{{…}}`).
   Plural keys follow the language's own forms (Chinese and Japanese have only `_other`).
3. Follow the glossary below and the register.
4. Check that `browserLanguage()` in `index.ts` picks it from the browser's tags (by default the part
   before the first `-`; Chinese is read by script, else region).
5. Add its date-fns locale in `lib/dateLocale.ts`.
6. A script the drawing fonts don't have needs its widths in `lib/infra/draw.ts`.

Register: informal in it / de / fr / es (the "tu" form; Brazilian Portuguese "você"). Simplified
Chinese is plain and concise, with "你" only where a person is addressed; full-width punctuation,
and a space between Chinese and Latin words. Japanese is polite (です・ます) in sentences and uses
noun forms on buttons and labels; full-width punctuation.

## Glossary

Use these renderings everywhere. "as is" = never translated.

| English | it | de | fr | es | pt (Brasil) | zh-Hans | ja |
|---|---|---|---|---|---|---|---|
| VLAN, DHCP, VIP, SSID, LAG, MAC, IP, CIDR, PoE, SFP, RJ45, VM, API, MFA, TOTP, OIDC, Wi-Fi, uplink, overlay, speedtest, token, passkey | as is | as is | as is | as is | as is | as is, but uplink 上行链路, overlay 叠加网络, speedtest 测速, token 令牌, passkey 通行密钥 | as is, but uplink アップリンク, overlay オーバーレイ, speedtest 速度テスト, token トークン, passkey パスキー |
| admin / manager / viewer (roles) | as is | as is | as is | as is | as is | as is | as is |
| workspace (also "tenant") | workspace | Arbeitsbereich | espace de travail | espacio de trabajo | espaço de trabalho | 工作区 | ワークスペース |
| Personal (workspace) | Personale | Persönlich | Personnel | Personal | Pessoal | 个人 | 個人 |
| site | sito | Standort | site | sitio | site | 站点 | 拠点 |
| network | rete | Netzwerk | réseau | red | rede | 网络 | ネットワーク |
| subnet | subnet | Subnetz | sous-réseau | subred | sub-rede | 子网 | サブネット |
| host | host | Host | hôte | host | host | 主机 | ホスト |
| appliance (switch, router, AP) | apparato | Netzwerkgerät | équipement | equipo | equipamento | 网络设备 | ネットワーク機器（機器） |
| access point | access point | Access Point | point d'accès | punto de acceso | access point | 接入点 | アクセスポイント |
| interface | interfaccia | Schnittstelle | interface | interfaz | interface | 接口 | インターフェース |
| port | porta | Port | port | puerto | porta | 端口 | ポート |
| front panel | pannello frontale | Frontansicht | face avant | panel frontal | painel frontal | 前面板 | 前面パネル |
| cable / cabled | cavo / cablato | Kabel / verkabelt | câble / câblé | cable / cableado | cabo / cabeado | 线缆 / 已接线 | ケーブル / ケーブル接続 |
| bond | bond | Bond | bond | bond | bond | 链路聚合 | ボンド |
| bridge | bridge | Bridge | pont | puente | bridge | 网桥 | ブリッジ |
| on (an interface on another: a VLAN or a bridge, never "bridged", #649) | su | auf | sur | sobre | em | 位于 | 〜上 |
| gateway | gateway | Gateway | passerelle | puerta de enlace | gateway | 网关 | ゲートウェイ |
| address | indirizzo | Adresse | adresse | dirección | endereço | 地址 | アドレス |
| reservation / reserved | prenotazione / prenotato | Reservierung / reserviert | réservation / réservé | reserva / reservado | reserva / reservado | 预留 / 已预留 | 予約 / 予約済み |
| free / used | libero / usato | frei / belegt | libre / utilisé | libre / usado | livre / usado | 空闲 / 已用 | 空き / 使用中 |
| next free | prossimo libero | nächste freie | prochaine libre | siguiente libre | próximo livre | 下一个空闲 | 次の空き |
| DHCP pool / lease | pool DHCP / lease | DHCP-Pool / Lease | plage DHCP / bail | pool DHCP / concesión | pool DHCP / concessão | DHCP 地址池 / 租约 | DHCP プール / リース |
| label | etichetta | Label | étiquette | etiqueta | etiqueta | 标签 | ラベル |
| cluster | cluster | Cluster | cluster | clúster | cluster | 集群 | クラスタ |
| node | nodo | Knoten | nœud | nodo | nó | 节点 | ノード |
| placement | posizionamento | Platzierung | placement | ubicación | posicionamento | 部署位置 | 配置 |
| physical / virtual | fisico / virtuale | physisch / virtuell | physique / virtuel | físico / virtual | físico / virtual | 物理 / 虚拟 | 物理 / 仮想 |
| gaps (incomplete records) | lacune | Lücken | lacunes | lagunas | lacunas | 缺失项 | 不足項目 |
| not recorded | non registrato | nicht erfasst | non renseigné | no registrado | não registrado | 未记录 | 未登録 |
| management IP | IP di gestione | Management-IP | IP d'administration | IP de gestión | IP de gerenciamento | 管理 IP | 管理 IP |
| site VPN | VPN tra siti | Standort-VPN | VPN inter-sites | VPN entre sitios | VPN entre sites | 站点间 VPN | 拠点間 VPN |
| mesh (an overlay VPN; plural) | mesh, f. (mesh) | Mesh, n. (Meshes) | mesh, m. (meshs) | mesh, f. (mesh) | mesh, f. (meshes) | Mesh 网络 | メッシュ |
| routing peer | peer di routing | Routing-Peer | pair de routage | par de enrutamiento | par de roteamento | 路由节点 | ルーティングピア |
| range (a mesh's CIDR) | intervallo | Bereich | plage | rango | faixa | 地址范围 | アドレス範囲 |
| exposed (an entry a mesh advertises) | esposta | freigegeben | exposé | expuesta | exposta | 发布 | 公開 |
| entry (named exposed CIDR) | voce | Eintrag | entrée | entrada | entrada | 条目 | エントリ |
| sign in / sign out | accedi / esci | anmelden / abmelden | se connecter / se déconnecter | iniciar sesión / cerrar sesión | entrar / sair | 登录 / 退出登录 | ログイン / ログアウト |
| settings | impostazioni | Einstellungen | paramètres | ajustes | configurações | 设置 | 設定 |
| backup / restore | backup / ripristino | Backup / Wiederherstellung | sauvegarde / restauration | copia de seguridad / restauración | backup / restauração | 备份 / 恢复 | バックアップ / 復元 |
| member | membro | Mitglied | membre | miembro | membro | 成员 | メンバー |
| audit log | registro attività | Audit-Log | journal d'audit | registro de auditoría | log de auditoria | 审计日志 | 監査ログ |
| documentation / page (#639) | documentazione / pagina | Dokumentation / Seite | documentation / page | documentación / página | documentação / página | 文档 / 页面 | ドキュメント / ページ |
| record (what a page links to) | scheda | Eintrag | fiche | ficha | registro | 记录 | レコード |
