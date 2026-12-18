# Getting an account

ORFEO gives accounts to people writing from an institution's address. You write to their helpdesk yourself, from an AI Safety for Italy address that we create for you. We are not part of the activation: once the account works, the checker tells us your username.

## 1. Get an AI Safety for Italy address

On the [Compute Cluster](/mentee/#cluster) tab, ask for the association's email address. We create it and write to you with the address and how to sign in.

## 2. Make an SSH key

ORFEO lets you in with a key, never with a password. On your computer, in a terminal:

```
ssh-keygen -t ed25519 -f ~/.ssh/orfeo_ed25519
```

It makes two files: `~/.ssh/orfeo_ed25519` is your **private key** and never leaves your computer; `~/.ssh/orfeo_ed25519.pub` is the public one, which you send.

## 3. Write to the ORFEO helpdesk

From your AI Safety for Italy address, write to `orfeo.helpdesk@areasciencepark.it`:

- Subject: `user creation` followed by your name and surname.
- Say that you are a mentee of the AI Safety for Italy mentorship, with the name of your project and of your mentor.
- Attach the **public** key, the `.pub` file.

The Compute Cluster tab has a button that opens this email already written.

> Write to the ORFEO helpdesk only to ask for your account. For anything else, ask us: we speak to them for the whole programme. See [Getting help](#help).

## 4. Log in

ORFEO answers with your username, usually within a few days. Then, from your computer:

```
ssh -i ~/.ssh/orfeo_ed25519 YOUR_USERNAME@195.14.102.215
```

To type less, add this to `~/.ssh/config` and log in with `ssh orfeo`:

```
Host orfeo
  HostName 195.14.102.215
  User YOUR_USERNAME
  IdentityFile ~/.ssh/orfeo_ed25519
```

Next: [install the checker](#checker).
