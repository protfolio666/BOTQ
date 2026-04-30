const {
  Client,
  GatewayIntentBits,
  PermissionsBitField,
  ChannelType,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle
} = require('discord.js');

const XLSX = require('xlsx');
const axios = require('axios');
const fs = require('fs');

require('dotenv').config();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent
  ]
});

const {
  TOKEN,
  GUILD_ID,
  CATEGORY_ID,
  LOG_CHANNEL_ID,
  EXTRA_ROLE_ID,
  UPLOAD_CHANNEL_ID
} = process.env;

client.once('clientReady', () => {
  console.log("Bot online");
});

// ---------- HELPERS ----------
const cleanId = v => v?.toString().replace(/[^0-9]/g, '').trim();

const resolveUser = async (guild, input) => {
  if (!input) return null;

  const id = cleanId(input);
  if (id.length >= 17) {
    try { return await guild.members.fetch(id); } catch {}
  }

  await guild.members.fetch();

  return guild.members.cache.find(m =>
    m.user.username.toLowerCase() === input.toLowerCase() ||
    m.nickname?.toLowerCase() === input.toLowerCase()
  );
};

// ---------- EXCEL ----------
client.on('messageCreate', async message => {
  if (message.author.bot) return;
  if (message.channel.id !== UPLOAD_CHANNEL_ID) return;

  if (!message.member.permissions.has(PermissionsBitField.Flags.Administrator)) {
    return message.reply("❌ Only admins can upload.");
  }

  const attachment = message.attachments.first();
  if (!attachment || !attachment.name.endsWith('.xlsx')) {
    return message.reply("❌ Upload .xlsx file");
  }

  await message.reply("📥 Processing...");

  try {
    const filePath = `matches_${Date.now()}.xlsx`;

    const res = await axios.get(attachment.url, { responseType: 'arraybuffer' });
    fs.writeFileSync(filePath, res.data);

    const workbook = XLSX.readFile(filePath);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const data = XLSX.utils.sheet_to_json(sheet);

    const guild = await client.guilds.fetch(GUILD_ID);

    const roundChannels = {};
    let roundCounters = {};
    const errors = [];

    let rowIndex = 1;

    for (const row of data) {

      rowIndex++;

      const round = row["Round"] || 1;
      if (!roundCounters[round]) roundCounters[round] = 1;

      const matchNumber = roundCounters[round];

      try {

        const rawP1 = row["Player1 ID"];
        const rawP2 = row["Player2 ID"];
        const rawAdmin = row["Admin ID"];

        const user1 = await resolveUser(guild, rawP1);
        const user2 = await resolveUser(guild, rawP2);
        const adminUser = await resolveUser(guild, rawAdmin);

        if (!user1 || !user2) {
          errors.push(
`Row ${rowIndex} | Match ${round}.${matchNumber}
P1: ${rawP1} | P2: ${rawP2}
❌ Player not resolved`
          );
          roundCounters[round]++;
          continue;
        }

        const matchMessage = row["Message"] || "No additional instructions.";

        // ---------- CREATE CHANNEL ----------
        if (!roundChannels[round]) {
          try {
            roundChannels[round] = await guild.channels.create({
              name: `R${round}-Matches`,
              type: ChannelType.GuildText,
              parent: CATEGORY_ID
            });
          } catch (err) {
            errors.push(`Row ${rowIndex} ❌ Channel creation failed: ${err.message}`);
            continue;
          }
        }

        const parentChannel = roundChannels[round];

        // ---------- CREATE THREAD ----------
        let thread;
        try {
          thread = await parentChannel.threads.create({
            name: `Match ${round}.${matchNumber}`,
            autoArchiveDuration: 1440,
            type: ChannelType.PrivateThread
          });
        } catch (err) {
          errors.push(
`Row ${rowIndex} | Match ${round}.${matchNumber}
❌ Thread creation failed: ${err.message}`
          );
          roundCounters[round]++;
          continue;
        }

        // ---------- ADD USERS ----------
        const participants = [user1, user2];

        if (adminUser) {
          participants.push(adminUser);
        } else if (rawAdmin) {
          errors.push(
`Row ${rowIndex} | Match ${round}.${matchNumber}
⚠️ Admin not resolved: ${rawAdmin}`
          );
        }

        for (const u of participants) {
          try {
            await thread.members.add(u.id);
          } catch (err) {
            errors.push(
`Row ${rowIndex} | Match ${round}.${matchNumber}
❌ Failed to add ${u.user.tag}`
            );
          }
        }

        // ---------- BUTTON ----------
        const rowBtn = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId(`close_${thread.id}`)
            .setLabel('Close Match')
            .setStyle(ButtonStyle.Danger)
        );

        // ✅ UPDATED PART (ROLE PING ADDED)
        await thread.send({
          content:
`<@&${EXTRA_ROLE_ID}>

🏆 **Match ${round}.${matchNumber}**
<@${user1.id}> vs <@${user2.id}>

👨‍💼 Admin: ${adminUser ? `<@${adminUser.id}>` : "Not Assigned"}

${matchMessage}`,
          components: [rowBtn]
        });

      } catch (err) {
        errors.push(
`Row ${rowIndex} | Match ${round}.${matchNumber}
❌ Unknown error: ${err.message}`
        );
      }

      roundCounters[round]++;
      await new Promise(r => setTimeout(r, 100));
    }

    fs.unlinkSync(filePath);

    if (errors.length > 0) {
      await message.reply(
`⚠️ Some matches failed:

${errors.slice(0, 10).join('\n\n')}

Total Errors: ${errors.length}`
      );
    } else {
      await message.reply("✅ Matches created successfully!");
    }

  } catch (err) {
    console.log(err);
    message.reply("❌ Error processing file.");
  }
});

// ---------- CLOSE ----------
client.on('interactionCreate', async interaction => {
  if (!interaction.isButton()) return;

  if (
    !interaction.member.permissions.has(PermissionsBitField.Flags.Administrator) &&
    !interaction.member.roles.cache.has(EXTRA_ROLE_ID)
  ) {
    return interaction.reply({ content: "❌ Not allowed", flags: 64 });
  }

  if (interaction.customId.startsWith('close_')) {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`yes_${interaction.channel.id}`).setLabel("Yes").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`no_${interaction.channel.id}`).setLabel("No").setStyle(ButtonStyle.Secondary)
    );

    return interaction.reply({
      content: "⚠️ Close match?",
      components: [row],
      flags: 64
    });
  }

  if (interaction.customId.startsWith('no_')) {
    return interaction.update({ content: "❌ Cancelled", components: [] });
  }

  if (interaction.customId.startsWith('yes_')) {

    const channel = interaction.channel;

    await interaction.update({ content: "Closing...", components: [] });

    let allMessages = [];
    let lastId;

    while (true) {
      const msgs = await channel.messages.fetch({ limit: 100, before: lastId });
      if (!msgs.size) break;
      allMessages.push(...msgs.values());
      lastId = msgs.last().id;
    }

    const content = allMessages
      .map(m => {
        const name = m.author.tag;
        const time = new Date(m.createdTimestamp).toLocaleString();
        return `[${time}] ${name}: ${m.content || "[No text]"}`;
      })
      .reverse()
      .join('\n');

    const final = `Closed by: ${interaction.user.tag}\n\n${content}`;

    const logChannel = await interaction.guild.channels.fetch(LOG_CHANNEL_ID);

    await logChannel.send({
      content: `Transcript from ${channel.name}`,
      files: [{ attachment: Buffer.from(final), name: `${channel.name}.txt` }]
    });

    setTimeout(() => channel.delete(), 3000);
  }
});

client.login(TOKEN);