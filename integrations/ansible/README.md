# Ansible Inventory Plugin for IPMaze

Use the Inventory Plugin to dynamically generate Ansible inventory from device data in IPMaze. 

## Options

Bold parameters are required.

| Parameter        | Description                                                                                                                     |
|------------------|---------------------------------------------------------------------------------------------------------------------------------|
| **api_endpoint** | IPMaze instance URL, for example https://ipmaze.example.com. (ENV: `IPMAZE_URL`)<br>The plugin appends `/api/inventory/ansible` |
| ca_path          | CA certificate bundle path                                                                                                      |
| cert             | Client certificate path                                                                                                         |
| follow_redirects | Redirect handling policy for the HTTP request (Default: `urllib2`)                                                              |
| key              | Client certificate key path                                                                                                     |
| **label**        | The single IPMaze label used to select hosts                                                                                    |
| **plugin**       | Name of this plugin                                                                                                             |
| **token**        | IPMaze bearer token (ENV: `IPMAZE_TOKEN`)                                                                                       |
| validate_certs   | Validate the server TLS certificate (Default: `true`)                                                                           |

## Example

```yaml
# ipmaze.yml
# Example command line: ansible-inventory -v --list -i ipmaze.yml

plugin: ipmaze
api_endpoint: https://ipmaze.example.com
label: ansible
token: "{{ lookup('env', 'IPMAZE_TOKEN') }}"
validate_certs: true
```

## License Information

GNU General Public License v3.0 or later.
