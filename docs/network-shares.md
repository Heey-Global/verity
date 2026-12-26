# Network shares

Network shares let agents work with folders on a file server or NAS over SMB,
the protocol Windows Explorer and macOS Finder use for shared folders. An
administrator connects a share once; each project then gets individual folders
on it, read only or read and write.

This does not need a network approval for the project's sandbox: the Verity server
connects to the NAS, not the sandbox. A tool that connects from the sandbox itself, such
as `ssh` or `rsync`, asks for access to the NAS's address and port first.

## Requirements

- The Verity server must reach the NAS on the network, for example because both
  are in the same local network or the server is connected through a VPN. Verity
  does not provide a tunnel into private networks.
- The share must offer SMB 3 with encryption. Verity refuses servers that cannot
  encrypt the connection, so file contents never cross the network in the clear.
- An account on the NAS for Verity. Agents can never do more than this account
  may; giving it access only to the shared folders Verity needs keeps the limit
  on the NAS as well.

### Example: Synology NAS

On a Synology NAS running DSM 7:

1. In **Control Panel › File Services › SMB**, enable the SMB service. Under
   **Advanced Settings**, set the minimum SMB protocol to SMB3 and the transport
   encryption mode to **Client defined** or **Force**; Verity always asks for
   encryption.
2. In **Control Panel › User & Group**, create a user for Verity and give it
   read/write or read-only permission on the shared folders it should reach.
3. The address is `smb://<nas-name-or-ip>/<shared-folder>`, for example
   `smb://diskstation.local/team`. The shared folders are listed under
   **Control Panel › Shared Folder**.

Other NAS systems and Samba servers work the same way: enable SMB 3, allow
encryption, create an account and use the shared folder's address.

## Connect a share

In **Settings › Connectors › Network shares**, choose **Add network share** and
enter a name, the address (`smb://server/shared-folder` or
`\\server\shared-folder`), the username and the password. Verity signs in with
encryption before it saves anything; a wrong password, an unknown shared folder
or a server without encryption is reported at the field it concerns.

The password is stored encrypted on the Verity server and is never shown again,
returned by the API or given to agents. Each share shows whether it is currently
reachable.

A new address or username needs the password entered again: the saved
password is only ever sent to the server and account it was entered for. Changing a share's address or
username ends every project's access to it: folders granted for one server,
shared folder or NAS account never silently follow it to another, since another
account may reach different files. The app asks before it saves such a change.
Add the folders to the projects again afterwards. Names are compared without
regard to letter case, as SMB servers do, so correcting only the case keeps the
folders. Changing only the password keeps them too.
**Disconnect share** removes the share and every project's folders on it; the
files stay on the NAS.

## Give a project folders

In **Project settings › Connectors › Network shares**, choose **Add folder**,
pick the share, open the folder and choose **Use this folder**. Then choose under
**Access** what each person's agents may do there:

- **No access**: the person's agents do not see the folder.
- **Read only**: agents can browse folders and read files.
- **Read & write**: agents can also create files and folders on their own and,
  after an approval card each time, replace, rename, move and delete them.

The first row, **Owners & admins**, applies to the project's creator, everyone
who manages the project and instance administrators. It starts at **Read
only**. Below it, every other member who may work with agents (Edit) has a row
of their own, starting at **No access**. No row limits another: a team member
may have Read & write where owners and administrators may only read. Members
who may only read the project never reach its network folders.

A turn uses the level of the person it runs for. An automation runs for the
person who set it up, so it has their access and loses it with them. A turn that
runs for nobody, such as one Verity started itself or an automation from before
sponsors were recorded, has no access. Without user accounts there is one
operator, who has the Owners & admins level.

When you invite someone with Edit, the invitation lists the project's folders
and sets their level in each, starting at **No access**. The levels apply when
the invitation is accepted. A member who loses Edit loses their folder levels,
and giving Edit back starts again from No access.

The folder includes its subfolders. Tap a folder in the list to change levels
or remove it from the project. Removing a folder or lowering anyone's level
applies to the next agent action, also in sessions that are already running.
When a project gets its first folder, sessions that are already running may only
see the network share tools after they are restarted. Project members see which
folders their project uses and their own level in each; adding, changing and
removing folders and levels is for administrators.

When updating from a version without per-person levels, every member with Edit
keeps the level the project had in each existing folder, and open invitations
with Edit give the same, so nobody loses access with the update.

## What agents can do

Agents in Claude and Codex sessions use these tools:

- `verity_share_folders`: the folders the person a turn runs for may use, with
  their level.
- `verity_share_list`: folders and files inside a granted folder. If a name or
  its parent folder contains private-use Unicode characters, the entry also
  includes an escaped `path` relative to the granted folder. Copy that value
  verbatim into subsequent calls. Some SMB servers use these characters to
  represent punctuation in filenames created on macOS.
- `verity_share_stat`: item type, size and metadata version without reading content.
- `verity_share_read`: a file's content, as text when it is valid UTF-8 and as
  base64 otherwise, with its version.
- `verity_share_create`: a new file. It fails if the name already exists and
  never replaces a file.
- `verity_share_update`: replaces a file. It needs the version from the agent's
  latest read and an approval card for every update.
- `verity_share_create_folder`: a new folder. It fails if the name already
  exists.
- `verity_share_rename`: gives a file or folder a new name in the same folder.
- `verity_share_move`: moves a file or folder within the granted folder, or into
  another read-write folder the project was granted on the same share.
- `verity_share_delete`: deletes a file with the version from the latest stat
  (or a legacy read version), an empty folder, or an entire folder tree with
  `kind: folder` and `recursive: true`.

Replacing, renaming, moving and deleting each need an approval card. Only
someone with Read & write in the folder can allow it, and for a move also at
the destination; another member watching the session who may only read cannot.
The card
names the share and the folders as they appear in Verity, says what approving
does, and shows the beginning of a replacement's new text; the full request is
one tap away. Nothing is replaced at the destination of a rename or move: it
fails if the name is taken.

**Deleting is permanent.** SMB has no recycle bin of its own, and Verity keeps
no copy. A deleted file can only be recovered if the NAS keeps a recycle bin for
the share. On a Synology NAS, enable it in **Control Panel › Shared Folder ›
Edit › Enable Recycle Bin**; other NAS systems and Samba (`vfs objects =
recycle`) offer the same. A file deleted with the version from read is moved
aside first, so in the recycle bin it appears under a hidden name that keeps
the original one: `.verity-<random>.<name>.old`. Files deleted with a stat
version or as part of a recursive deletion are removed in place through an SMB
delete-on-close request; whether a recycle bin keeps them depends on the NAS.
The stat tool only reads SMB metadata.
For deletion using a stat version, Verity computes a content checksum when
creating the approval and compares it again under an exclusive SMB file
handle. File content is kept out of the agent response. This path supports
files larger than the content-read limit, up to 256 MB, and uses the same server requirements
as recursive deletion.

Recursive deletion is available only on shares whose SMB server refuses to
follow file and directory links. On Samba, set `follow symlinks = no` for the
share. On other NAS servers, verify equivalent behavior, including links
within the share. Then set `VERITY_SMB_NO_LINK_SHARES` in the Verity server
environment to a JSON array of exact host, port and share triples, for example
`[["nas.example.net", 445, "archive"]]`. Use port 445 for a default-port
connection. Remove the entry before changing the server's link policy.
Verity checks the configured endpoint at inventory time and at execution.
An approved recursive deletion runs as a managed operation bound to the
turn. If it has not finished after about 45 seconds, the agent receives a
transfer ID and follows it with `transfer_status` or `transfer_cancel`. Empty
folders are removed through a Samba handle that blocks other clients from
renaming or replacing them; Verity checks the folder's identity again while
that handle is open. Recursive deletion refuses path components that may be
SMB 8.3 short names (containing `~`), and treats such grant paths as covering
every sibling of the aliased folder.
Recursive deletion conservatively protects overlapping grant paths on
connections with the same share name, even if they use different hostnames
or ports.

Recursive deletion compares file contents with SHA-256 as well as SMB metadata.
The final content check and deletion use one exclusive SMB file handle. If the
file is already open through SMB and the handle cannot be acquired, Verity
stops. This operation requires SMB port 445 and Samba's Python bindings
(`python3-samba` on Debian, included in the Verity server image).
Every file is read in full when the approval is prepared, again after
approval, when the deletion starts and once more under the exclusive handle.
Deletion with a stat version and recursive deletion therefore cover at most
256 MB of file contents per request; delete larger files or subfolders
separately. At most four recursive deletions run on a server at once.
It asks for one approval and shows the target, file and subfolder
counts, and total size. The operation supports up to 500 entries, including the
target folder. Verity checks the inventory again before removing its entries
and stops if it detects a change or an error. SMB does not provide an atomic
delete for a directory tree. If the operation stops partway through, check the
remaining contents before asking for another approval.

The granted folder itself cannot be renamed, moved or deleted. Neither can a
folder that is granted to any project or contains one, nor can something be
created, moved or renamed onto such a path, also when the granted folder is
missing on the share at the moment: folder grants are paths, and the change would
otherwise leave a project without its folder or point the grant at other files.
This covers grants made through any connection with the same address, port
and shared folder. Verity cannot tell that two different addresses, such as an
IP address and a host name, reach the same NAS, so connect each shared folder
only once.

If the NAS refuses the saved sign-in details, agents leave the share alone for
five minutes instead of retrying, so a changed NAS password does not lock out
the Verity server. Entering the new password in the share's settings ends the
pause at once.

Reads are limited to files of 10 MB; the size is checked before and after the
transfer, and a file that grows during it is bounded only by the timeout. A write is limited by the 2 MiB size of
an agent tool request, so about 2 MB of text or 1.5 MB of base64-encoded
content per create or update. Each step of an operation times out after 30
seconds.

Agents with a read grant can use the network share tool's `download` action
to save a binary or text file at a new relative path in the session workspace
root. The tool returns the relative filename and byte count. It does not show
an additional approval prompt.

## Folder boundaries and conflicts

Paths are relative to the granted folder. Verity rejects `..`, alternate data
streams and other special names before a request reaches the NAS, so a path can
never name something outside the folder.

The NAS itself resolves symbolic links inside a share, and SMB does not tell
the client that an entry is a link. A link inside a granted folder that points
elsewhere on the same share therefore opens its target. If the share contains
such links, disable following them on the NAS (for Samba, `follow symlinks = no`
or `wide links = no` on the share), or grant only folders without them.

Agents with write access can use `verity_share_upload` with a relative
`workspacePath` and a new destination `path` inside the share. Uploads
use the workspace file directly and publish after the transfer and access
checks. Existing destination files are preserved. Agent file transfers
are constrained by available storage and quotas. Set `background: true`
for transfers that need to outlive the initiating tool call. Use
`verity_share_transfer_status` or `verity_share_transfer_cancel` with
the returned transfer ID. The transfer remains bound to its running turn
and is cancelled when that turn or its project transport ends.

An update only replaces the exact file the agent read. Verity uploads the new
content under a temporary name, moves the current file aside, compares it byte
for byte with the version the agent read and only then puts the new file in
place. If someone changed the file in the meantime, the original is put back and
the agent gets a conflict instead of overwriting the change. If the original
cannot be put back because a new file took its name in the meantime, both are
kept: the new file under the name, the original under a hidden
`.verity-….old` name next to it, and the agent is told so. If the connection drops while the original is moved aside and
Verity cannot reach the NAS to put it back, the agent is told to check the
folder: the original then remains under its hidden name. The same applies if the Verity server stops during
those moments: look for a hidden `.verity-….old` file next to the file and
rename it back. Deleting a file follows the same steps: the file is moved
aside, compared with the version the agent read and only then deleted; a
changed file is put back. Creating a file
fails instead of replacing one that appeared in the meantime. A program that
keeps the file open and writes to it during those few moments is not detected.

## Logging

Every agent call is recorded in the tool audit trail without its arguments.
Every change is also logged by the server with project, the person it was made
for, folder, action, path, the destination of a rename or move and the size of a
write; file contents and credentials are never logged.

## Server installation

For agent downloads outside the Verity server image, the Linux host also needs
procfs, GNU coreutils (`ln`), and util-linux (`prlimit`). Downloads are
staged outside what the agent can see and then hard-linked into the workspace:
next to the project directory when sessions live in the project's
`.verity-sessions` directory, otherwise next to the session workspace. The
staging directory and the workspace must be on the same filesystem and mount,
and the server needs write access to the staging directory. A download is
refused while less than about 2 GB would remain free on that volume.

The Verity server image includes Samba's `smbclient`, which carries out every
SMB operation. When running the server outside the image, install `smbclient`
(Samba 4.15 or newer) so it is on the server's `PATH`.
