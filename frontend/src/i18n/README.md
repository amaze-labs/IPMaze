# Translations (#330)

The UI is translated with [react-i18next](https://react.i18next.com/). English is the source:
every string lives in `locales/en/<namespace>.json`, and `npm run typecheck` checks every
`t("…")` against those files. The other languages (`it`, `de`, `fr`, `es`, `pt` = Brazilian Portuguese) mirror the same
files; a key they lack shows the English text.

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
3. Follow the glossary below, informal register (the "tu" form; Brazilian Portuguese "você").

## Glossary

Use these renderings everywhere. "as is" = never translated.

| English | it | de | fr | es | pt (Brasil) |
|---|---|---|---|---|---|
| VLAN, DHCP, VIP, SSID, LAG, MAC, IP, CIDR, PoE, SFP, RJ45, VM, API, MFA, TOTP, OIDC, Wi-Fi, uplink, overlay, speedtest, token, passkey | as is | as is | as is | as is | as is |
| admin / manager / viewer (roles) | as is | as is | as is | as is | as is |
| workspace (also "tenant") | workspace | Arbeitsbereich | espace de travail | espacio de trabajo | espaço de trabalho |
| Personal (workspace) | Personale | Persönlich | Personnel | Personal | Pessoal |
| site | sito | Standort | site | sitio | site |
| network | rete | Netzwerk | réseau | red | rede |
| subnet | subnet | Subnetz | sous-réseau | subred | sub-rede |
| host | host | Host | hôte | host | host |
| appliance (switch, router, AP) | apparato | Netzwerkgerät | équipement | equipo | equipamento |
| access point | access point | Access Point | point d'accès | punto de acceso | access point |
| interface | interfaccia | Schnittstelle | interface | interfaz | interface |
| port | porta | Port | port | puerto | porta |
| front panel | pannello frontale | Frontansicht | face avant | panel frontal | painel frontal |
| cable / cabled | cavo / cablato | Kabel / verkabelt | câble / câblé | cable / cableado | cabo / cabeado |
| bond | bond | Bond | bond | bond | bond |
| bridge | bridge | Bridge | pont | puente | bridge |
| on (an interface on another: a VLAN or a bridge, never "bridged", #649) | su | auf | sur | sobre | em |
| gateway | gateway | Gateway | passerelle | puerta de enlace | gateway |
| address | indirizzo | Adresse | adresse | dirección | endereço |
| reservation / reserved | prenotazione / prenotato | Reservierung / reserviert | réservation / réservé | reserva / reservado | reserva / reservado |
| free / used | libero / usato | frei / belegt | libre / utilisé | libre / usado | livre / usado |
| next free | prossimo libero | nächste freie | prochaine libre | siguiente libre | próximo livre |
| DHCP pool / lease | pool DHCP / lease | DHCP-Pool / Lease | plage DHCP / bail | pool DHCP / concesión | pool DHCP / concessão |
| label | etichetta | Label | étiquette | etiqueta | etiqueta |
| cluster | cluster | Cluster | cluster | clúster | cluster |
| node | nodo | Knoten | nœud | nodo | nó |
| placement | posizionamento | Platzierung | placement | ubicación | posicionamento |
| physical / virtual | fisico / virtuale | physisch / virtuell | physique / virtuel | físico / virtual | físico / virtual |
| gaps (incomplete records) | lacune | Lücken | lacunes | lagunas | lacunas |
| not recorded | non registrato | nicht erfasst | non renseigné | no registrado | não registrado |
| management IP | IP di gestione | Management-IP | IP d'administration | IP de gestión | IP de gerenciamento |
| site VPN | VPN tra siti | Standort-VPN | VPN inter-sites | VPN entre sitios | VPN entre sites |
| mesh (an overlay VPN; plural) | mesh, f. (mesh) | Mesh, n. (Meshes) | mesh, m. (meshs) | mesh, f. (mesh) | mesh, f. (meshes) |
| routing peer | peer di routing | Routing-Peer | pair de routage | par de enrutamiento | par de roteamento |
| range (a mesh's CIDR) | intervallo | Bereich | plage | rango | faixa |
| exposed (an entry a mesh advertises) | esposta | freigegeben | exposé | expuesta | exposta |
| entry (named exposed CIDR) | voce | Eintrag | entrée | entrada | entrada |
| sign in / sign out | accedi / esci | anmelden / abmelden | se connecter / se déconnecter | iniciar sesión / cerrar sesión | entrar / sair |
| settings | impostazioni | Einstellungen | paramètres | ajustes | configurações |
| backup / restore | backup / ripristino | Backup / Wiederherstellung | sauvegarde / restauration | copia de seguridad / restauración | backup / restauração |
| member | membro | Mitglied | membre | miembro | membro |
| audit log | registro attività | Audit-Log | journal d'audit | registro de auditoría | log de auditoria |
| documentation / page (#639) | documentazione / pagina | Dokumentation / Seite | documentation / page | documentación / página | documentação / página |
| record (what a page links to) | scheda | Eintrag | fiche | ficha | registro |
