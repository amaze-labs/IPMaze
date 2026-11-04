# Translations (#330)

The UI is translated with [react-i18next](https://react.i18next.com/). English is the source:
every string lives in `locales/en/<namespace>.json`, and `npm run typecheck` checks every
`t("…")` against those files. The other languages (`it`, `de`, `fr`, `es`) mirror the same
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
- Numbers and dates: `n.toLocaleString(locale())`, `new Intl.DateTimeFormat(locale(), …)` — `locale()` from `@/i18n`.
- Not translated: identifiers and recorded data (hostnames, CIDRs, MACs, names the user typed), the
  API's `detail` messages (until #332), and the terms in the glossary marked "as is".

## Adding a language

1. Add its code to `LANGUAGES` / `LANGUAGE_NAMES` in `index.ts` and to `UI_LANGUAGES` in `backend/models.py`.
2. Copy `locales/en/` to `locales/<code>/` and translate the values (never the keys, never `{{…}}`).
3. Follow the glossary below, informal register (the "tu" form).

## Glossary

Use these renderings everywhere. "as is" = never translated.

| English | it | de | fr | es |
|---|---|---|---|---|
| VLAN, DHCP, VIP, SSID, LAG, MAC, IP, CIDR, PoE, SFP, RJ45, VM, API, MFA, TOTP, OIDC, Wi-Fi, uplink, overlay, speedtest, token | as is | as is | as is | as is |
| admin / manager / viewer (roles) | as is | as is | as is | as is |
| workspace (also "tenant") | workspace | Arbeitsbereich | espace de travail | espacio de trabajo |
| Personal (workspace) | Personale | Persönlich | Personnel | Personal |
| site | sito | Standort | site | sitio |
| network | rete | Netzwerk | réseau | red |
| subnet | subnet | Subnetz | sous-réseau | subred |
| host | host | Host | hôte | host |
| appliance (switch, router, AP) | apparato | Netzwerkgerät | équipement | equipo |
| access point | access point | Access Point | point d'accès | punto de acceso |
| interface | interfaccia | Schnittstelle | interface | interfaz |
| port | porta | Port | port | puerto |
| front panel | pannello frontale | Frontansicht | face avant | panel frontal |
| cable / cabled | cavo / cablato | Kabel / verkabelt | câble / câblé | cable / cableado |
| bond | bond | Bond | bond | bond |
| bridge | bridge | Bridge | pont | puente |
| gateway | gateway | Gateway | passerelle | puerta de enlace |
| address | indirizzo | Adresse | adresse | dirección |
| reservation / reserved | prenotazione / prenotato | Reservierung / reserviert | réservation / réservé | reserva / reservado |
| free / used | libero / usato | frei / belegt | libre / utilisé | libre / usado |
| next free | prossimo libero | nächste freie | prochaine libre | siguiente libre |
| DHCP pool / lease | pool DHCP / lease | DHCP-Pool / Lease | plage DHCP / bail | pool DHCP / concesión |
| label | etichetta | Label | étiquette | etiqueta |
| cluster | cluster | Cluster | cluster | clúster |
| node | nodo | Knoten | nœud | nodo |
| placement | posizionamento | Platzierung | placement | ubicación |
| physical / virtual | fisico / virtuale | physisch / virtuell | physique / virtuel | físico / virtual |
| gaps (incomplete records) | lacune | Lücken | lacunes | lagunas |
| not recorded | non registrato | nicht erfasst | non renseigné | no registrado |
| management IP | IP di gestione | Management-IP | IP d'administration | IP de gestión |
| site VPN | VPN tra siti | Standort-VPN | VPN inter-sites | VPN entre sitios |
| sign in / sign out | accedi / esci | anmelden / abmelden | se connecter / se déconnecter | iniciar sesión / cerrar sesión |
| settings | impostazioni | Einstellungen | paramètres | ajustes |
| backup / restore | backup / ripristino | Backup / Wiederherstellung | sauvegarde / restauration | copia de seguridad / restauración |
| member | membro | Mitglied | membre | miembro |
| audit log | registro attività | Audit-Log | journal d'audit | registro de auditoría |
