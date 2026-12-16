:rtshare
 !a @a #0 = [ #0 R ]
 @a q #3 - #3 L #0 = [ @a R ]
 #30 rtalloc !b @a @b #28 rtcopy
 #1 @a #28 + s #1 @b #28 + s @b
;

:rtunique
 !a @a #0 = [ #0 R ]
 @a q #3 - #3 L #0 = [ @a R ]
 @a #28 + q #0 = [ @a R ]
 @a rtvalue !n @a rtstride !s @n !k
 @a q #5 = [ #4 !k ( @k @n L [ @k #2 * !k #1 | #0 ] ) ]
 @k @s * rtalloc !p @a rtdata @p @n @s * rtcopy
 @p @s + #8 - !c @n !i
 ( @i [ @c q rtshare @c s @c @s + !c @i #1 - !i #1 | #0 ] )
 @p @a #10 + s @k @a #18 + s #0 @a #28 + s
 @a q #5 = [ @k #4 < rtalloc @a #20 + s @a rtrehash ]
 @a
;
