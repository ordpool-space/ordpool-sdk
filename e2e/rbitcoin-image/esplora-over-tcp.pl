#!/usr/bin/perl
# esplora-over-tcp.pl <socket> <program> [argument...]
#
# Starts <program> (rbitcoin-node, told to listen on <socket>) and carries the
# connections to TCP port 3000 to that socket.
#
# rbitcoin has one Esplora listener, TCP or a unix socket, and serves
# /internal/* on the socket only. The ordpool backend needs those routes and
# reads the socket, as in production; pages and specs need TCP. Both ask the
# same node this way.
#
# /internal/* is therefore reachable on port 3000 too. No app may use it: in
# production it is not public.
#
# It carries bytes and knows no HTTP: no retry, no buffer beyond one read, the
# end of one direction is passed on as the end of that direction, and a side
# that breaks off closes the other. A connection that finds no socket is closed
# at once and named on stderr. A stop is passed to <program> and waited for. The
# container ends with <program>, with its status; if this script fails, it stops
# <program> and ends with an error, and as the container's first process it takes
# <program> along however it dies. The image's own Perl runs it (perl-base),
# nothing is installed.
use strict;
use warnings;
use IO::Socket::INET;
use IO::Socket::UNIX;
use Errno;
use POSIX ':sys_wait_h';

my ($path, @program) = @ARGV;
die "usage: esplora-over-tcp.pl <socket> <program> [argument...]\n" unless @program;
my $port = $ENV{ESPLORA_TCP_PORT} // 3000;

my $listener = IO::Socket::INET->new(LocalAddr => '0.0.0.0', LocalPort => $port, Proto => 'tcp', Listen => 128, ReuseAddr => 1)
  or die "esplora-over-tcp: cannot listen on port $port: $@\n";

my $node = fork() // die "esplora-over-tcp: fork: $!\n";
if ($node == 0) {
  close $listener;
  exec { $program[0] } @program or do { warn "esplora-over-tcp: cannot start $program[0]: $!\n"; POSIX::_exit(127) };
}

$SIG{PIPE} = 'IGNORE';
$SIG{$_} = sub { kill TERM => $node } for qw(TERM INT);
my $ended;
my $reap = sub {
  local ($!, $?);
  while ((my $pid = waitpid(-1, WNOHANG)) > 0) { $ended = $? if $pid == $node }
};
$SIG{CHLD} = $reap;
# A program that ended before this line has sent its signal already.
$reap->();

# One direction. Its end is passed on; an error closes both sides.
sub carry {
  my ($from, $to) = @_;
  while (1) {
    my $read = sysread($from, my $bytes, 65536);
    next if !defined $read && $!{EINTR};
    last if !defined $read;
    if ($read == 0) { shutdown($to, 1); return }
    for (my $sent = 0; $sent < $read;) {
      my $n = syswrite($to, $bytes, $read - $sent, $sent);
      next if !defined $n && $!{EINTR};
      if (!defined $n) { shutdown($_, 2) for $from, $to; return }
      $sent += $n;
    }
  }
  shutdown($_, 2) for $from, $to;
}

# A short wait, so that a child that ends just before the call is seen as well.
$listener->timeout(1);
until (defined $ended) {
  my $client = $listener->accept;
  if (!$client) {
    next if $!{ETIMEDOUT} || $!{EINTR} || $!{EAGAIN} || $!{ECONNABORTED};
    warn "esplora-over-tcp: accept: $!\n";
    kill TERM => $node;
    sleep 1 until defined $ended;
    exit 1;
  }
  my $pid = fork();
  if (!defined $pid) { warn "esplora-over-tcp: fork: $!\n"; close $client; next }
  if ($pid) { close $client; next }
  $SIG{$_} = 'DEFAULT' for qw(TERM INT CHLD);
  close $listener;
  my $server = IO::Socket::UNIX->new(Peer => $path);
  if (!$server) { warn "esplora-over-tcp: cannot reach $path: $!\n"; POSIX::_exit(1) }
  my $other = fork() // POSIX::_exit(1);
  if ($other == 0) { carry($client, $server); POSIX::_exit(0) }
  carry($server, $client);
  waitpid($other, 0);
  POSIX::_exit(0);
}

my $status = WIFSIGNALED($ended) ? 128 + WTERMSIG($ended) : WEXITSTATUS($ended);
warn "esplora-over-tcp: $program[0] ended with status $status\n";
exit $status;
