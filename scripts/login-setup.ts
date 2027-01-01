import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { createTotpSecret, hashPassword, verifyTotp } from '../lib/auth'

const MIN_LENGTH = 12

let isHidden = false
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!isHidden) process.stdout.write(chunk)
    done()
  },
})
const rl = createInterface({ input: process.stdin, output, terminal: true })
rl.on('SIGINT', () => process.exit(130))

async function askHidden(prompt: string): Promise<string> {
  process.stdout.write(prompt)
  isHidden = true
  const answer = await rl.question('')
  isHidden = false
  process.stdout.write('\n')
  return answer
}

async function askPassword(): Promise<string> {
  for (;;) {
    const password = await askHidden(`Password (at least ${MIN_LENGTH} characters, not shown): `)
    if (password.length < MIN_LENGTH) console.log('Too short. Several random words work well.')
    else if (password !== (await askHidden('Repeat it: '))) console.log("They don't match.")
    else return password
  }
}

async function main() {
  const password = await askPassword()
  const secret = createTotpSecret()
  console.log(`
In your authenticator app, choose "Enter a setup key":
  Account: Tickr
  Key:     ${secret.match(/.{4}/g)!.join(' ')}
  Type:    Time based
`)
  while (!verifyTotp(secret, await rl.question('Code the app shows now: '))) {
    console.log("That code doesn't match. Check the key and the phone's clock, then try again.")
  }
  console.log(`
It works. Set these where Tickr runs, then redeploy or restart. Keep them private:

AUTH_PASSWORD_HASH=${await hashPassword(password)}
AUTH_TOTP_SECRET=${secret}
`)
  rl.close()
}

main()
